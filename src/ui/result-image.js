import { getLanguage, getLocale, t } from "../i18n/index.js";

const ui = {
  ja:["画像を保存","Xの投稿画面を開く","結果画像を用意しています","保存した画像をXで添付できます","画像を作れませんでした。本文のみ共有できます"],
  en:["Save image","Open X composer","Preparing result image","Attach the saved image in X","Image unavailable. You can still share text"],
  es:["Guardar imagen","Abrir editor de X","Preparando la imagen","Adjunta la imagen guardada en X","Imagen no disponible; puedes compartir texto"],
  "pt-BR":["Salvar imagem","Abrir editor do X","Preparando a imagem","Anexe a imagem salva no X","Imagem indisponível; compartilhe o texto"],
  "zh-Hans":["保存图片","打开 X 发帖页","正在制作结果图片","在 X 中附上已保存的图片","无法生成图片，仍可分享文字"],
  fr:["Enregistrer l’image","Ouvrir le composeur X","Préparation de l’image","Joignez l’image dans X","Image indisponible ; partage de texte possible"],
  de:["Bild speichern","X-Editor öffnen","Ergebnisbild wird erstellt","Hänge das Bild in X an","Bild nicht verfügbar. Text bleibt teilbar"],
  ko:["이미지 저장","X 작성 화면 열기","결과 이미지 준비 중","X에서 저장한 이미지를 첨부하세요","이미지를 만들지 못했습니다. 글은 공유할 수 있습니다"],
  ru:["Сохранить изображение","Открыть редактор X","Подготовка изображения","Прикрепите изображение в X","Изображение недоступно. Можно отправить текст"],
  it:["Salva immagine","Apri la bozza su X","Preparazione dell’immagine","Allega l’immagine salvata in X","Immagine non disponibile. Puoi condividere il testo"],
  "zh-Hant":["儲存圖片","開啟 X 發文頁","正在製作結果圖片","在 X 中附上已儲存的圖片","無法製作圖片，仍可分享文字"],
  id:["Simpan gambar","Buka editor X","Menyiapkan gambar hasil","Lampirkan gambar yang disimpan di X","Gambar tidak tersedia; teks masih bisa dibagikan"],
  tr:["Görseli kaydet","X düzenleyicisini aç","Sonuç görseli hazırlanıyor","Kaydedilen görseli X’te ekle","Görsel yok. Metni paylaşabilirsin"],
  vi:["Lưu hình","Mở trình soạn X","Đang tạo hình kết quả","Đính kèm hình đã lưu trong X","Không tạo được hình; vẫn có thể chia sẻ văn bản"],
  th:["บันทึกรูป","เปิดหน้าสร้างโพสต์ X","กำลังเตรียมรูปผลลัพธ์","แนบรูปที่บันทึกใน X","สร้างรูปไม่ได้ แต่ยังแชร์ข้อความได้"],
};

export const resultImageSnapshot = (root) => {
  const value = id => root.querySelector("#" + id)?.textContent?.trim() ?? "";
  const list = sel => [...root.querySelectorAll(sel)];
  const row = (element, label, metric) => [element.querySelector(label)?.textContent.trim() ?? "",element.querySelector(metric)?.textContent.trim() ?? ""];
  return {
    locale:getLocale(), title:t("HANABINプレイ結果"), score:t("SCORE"), points:value("result-score"), status:value("result-status"),
    stats:list("#result-screen .result-grid > div").map(element=>row(element,"span","strong")),
    breakdown:list("#result-screen .result-breakdown dl > div").map(element=>row(element,"dt","dd")),
    best:[...root.querySelectorAll("#result-screen .result-record > *")].map(e=>e.textContent.replace(/\s+/g," ").trim()).filter(Boolean).join(": "),
    newBest:root.querySelector("#result-best-mark")?.hidden ? "" : value("result-best-mark"),
    hint:value("result-hint"),
  };
};

function renderCard(document, card) {
  const canvas=document.createElement("canvas"),ctx=canvas.getContext("2d");
  if(!ctx)throw new Error("Canvas unavailable");
  const font=(size,weight)=>weight+" "+size+"px system-ui, -apple-system, sans-serif";
  const segment=typeof Intl.Segmenter==="function"?new Intl.Segmenter(card.locale,{granularity:"grapheme"}):null;
  const entries=[],panels=[];
  const pale="#B9CBDF",white="#F4F9FF",cyan="#7BE8FF",mint="#82E5BF";
  function block(text,{size,weight=650,color=white,left=68,width=704,center=true,y}) {
    if(!text)return y;
    ctx.font=font(size,weight);
    const fragments=segment?[...segment.segment(text)].map(x=>x.segment):[...text];
    let line="";
    function emit(raw) {
      const s=raw.trim();
      if(!s)return;
      const x=center?left+(width-ctx.measureText(s).width)/2:left;
      entries.push({s,x,y,size,weight,color});
      y+=Math.ceil(size*1.35);
    }
    for(const c of fragments){
      if(line&&ctx.measureText(line+c).width>width){
        const gap=line.lastIndexOf(" ");
        if(gap>line.length/2){emit(line.slice(0,gap));line=line.slice(gap+1)+c;}
        else{emit(line);line=c.trimStart();}
      }else line+=c;
    }
    if(line)emit(line);
    return y;
  }
  let y=72;
  y=block(card.title,{size:51,weight:850,y});
  y=block(card.status,{size:28,color:mint,y:y+6});
  const heroY=y+18;
  y=block(card.score,{size:24,weight:750,color:pale,y:heroY+26});
  let scoreSize=92;
  // Keep the score on one line, including locale-specific thousands separators.
  do {ctx.font=font(scoreSize,900);if(ctx.measureText(card.points).width<=680||scoreSize===36)break;scoreSize-=2;}while(scoreSize>=36);
  y=block(card.points,{size:scoreSize,weight:900,color:cyan,left:80,width:680,y});
  if(card.newBest)y=block(card.newBest,{size:28,weight:800,color:"#FFE099",y:y+2});
  panels.push({x:60,y:heroY,w:720,h:y-heroY+18,fill:"#132339",line:"#304662"});
  y+=40;
  function metrics(rows,tiles){
    const base=tiles?60:94,step=tiles?368:334,tileWidth=tiles?352:316;
    for(let i=0;i<rows.length;i+=2){
      const top=y;
      let bottom=top;
      for(let k=0;k<2;k++){
        if(!rows[i+k])continue;
        const left=base+k*step;
        if(tiles){
          let rowY=block(rows[i+k][0],{size:25,color:pale,left:left+14,width:tileWidth-28,y:top+15});
          rowY=block(rows[i+k][1],{size:32,weight:850,left:left+14,width:tileWidth-28,y:rowY});
          bottom=Math.max(bottom,rowY+12);
        }else{
          let rowY=block(rows[i+k][0],{size:24,color:pale,left,width:tileWidth,y:top,center:false});
          rowY=block(rows[i+k][1],{size:29,weight:820,left,width:tileWidth,y:rowY,center:false});
          bottom=Math.max(bottom,rowY);
        }
      }
      if(tiles)for(let k=0;k<2&&i+k<rows.length;k++){
        panels.push({x:base+k*step,y:top,w:tileWidth,h:bottom-top,fill:"#121E32",line:"#293B56"});
      }
      y=bottom+(tiles?13:7);
    }
  }
  metrics(card.stats,true);
  const detailY=y+14;
  y=block(t("得点内訳"),{size:30,weight:820,color:cyan,left:94,width:652,y:detailY+23,center:false})+13;
  metrics(card.breakdown,false);
  panels.push({x:60,y:detailY,w:720,h:y-detailY+13,fill:"#0E1B2F",line:"#293B56"});
  y=block(card.best,{size:27,weight:750,color: white,y:y+41});
  y=block(card.hint,{size:25,weight:570,color:cyan,y:y+12});
  canvas.width=840;canvas.height=y+64;
  const wash=ctx.createLinearGradient(0,0,680,canvas.height);
  wash.addColorStop(0,"#14253A");wash.addColorStop(1,"#090E1D");
  ctx.fillStyle=wash;ctx.fillRect(0,0,840,canvas.height);
  function panel({x,y,w,h,fill,line}) {
    ctx.beginPath();ctx.roundRect(x,y,w,h,23);
    if(fill){ctx.fillStyle=fill;ctx.fill();}
    ctx.lineWidth=2;ctx.strokeStyle=line;ctx.stroke();
  }
  panel({x:29,y:29,w:782,h:canvas.height-58,line:"#2C405C"});
  for(const p of panels)panel(p);
  ctx.textBaseline="top";
  for(const e of entries){ctx.font=font(e.size,e.weight);ctx.fillStyle=e.color;ctx.fillText(e.s,e.x,e.y);}
  return canvas;
}

export function createResultImage(root) {
  const panel=root.querySelector("#result-image-panel"),save=root.querySelector("#result-image-save"),x=root.querySelector("#result-image-x"),status=root.querySelector("#result-image-status");
  let revision=0,key="",pending=false,failed=false,file=null,blobUrl="",busy=false,content=null;
  function clear(){
    revision++;key="";pending=false;failed=false;file=null;busy=false;content=null;
    if(blobUrl)URL.revokeObjectURL(blobUrl);
    blobUrl="";
    if(panel){panel.hidden=true;panel.open=false;save.hidden=true;save.removeAttribute("href");}
  }
  return {
    clear,
    prepare(resultKey,card,text,url){
      if(!panel)return;
      const next=JSON.stringify([resultKey,card,text,url]);if(next===key)return;
      clear();key=next;const current=revision;
      const labels=ui[getLanguage()]??ui.en;
      content={text,url};
      pending=true;panel.hidden=false;status.textContent=labels[2];
      panel.querySelector("summary").textContent=labels[0];save.textContent=labels[0];x.textContent=labels[1];
      x.href="https://x.com/intent/tweet?"+new URLSearchParams({text});
      const fail=()=>{if(current===revision){pending=false;failed=true;status.textContent=labels[4];}};
      const paint=()=>{
        if(current!==revision)return;
        try{
          renderCard(root.ownerDocument,card).toBlob(blob=>{
            if(current!==revision)return;
            if(!blob){fail();return;}
            try {
              file=typeof File==="function"?new File([blob],"hanabin-result.png",{type:"image/png"}):null;
              blobUrl=URL.createObjectURL(blob);save.href=blobUrl;save.hidden=false;status.textContent=labels[3];pending=false;
            } catch { fail(); }
          },"image/png");
        }catch{fail();}
      };
      if(root.ownerDocument.fonts?.status==="loading")root.ownerDocument.fonts.ready.then(paint,paint);else paint();
    },
    activate(openText){
      if(!panel||!content)return openText();
      if(busy)return false;
      if(pending){panel.open=true;return false;}
      if(failed||!blobUrl){panel.open=true;return openText();}
      const current=revision, payload={files:[file],text:content.text.replace("\n"+content.url,""),url:content.url};
      let compatible=false;
      try{compatible=!!file&&typeof navigator.share==="function"&&navigator.canShare?.({files:[file]})===true&&navigator.canShare(payload)===true;}catch{}
      if(!compatible){panel.open=true;save.click();return openText();}
      busy=true;
      const done=error=>{if(current===revision){busy=false;if(error&&error.name!=="AbortError")panel.open=true;}};
      try{Promise.resolve(navigator.share(payload)).then(()=>done(),done);}catch(error){done(error);}
      return true;
    }
  };
}
