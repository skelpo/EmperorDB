// Run node site/diagrams.mjs to refresh the self-contained README and site figures.
import { mkdirSync, writeFileSync } from "node:fs"
const dir = new URL("../docs/graphics/", import.meta.url)
mkdirSync(dir, {recursive:true})

const gold="#ffbc36", cream="#fff8e9", muted="#c3bbac", mint="#8de0bd", blue="#9ac8fc"
const box = (x,y,w,h,r=10,fill="#25241f",stroke="#514b3f") =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}"/>`
const text = (x,y,s,size=16,color=cream,weight=500,anchor="start",mono=false) =>
  `<text x="${x}" y="${y}" font-family="${mono?"ui-monospace,Menlo,Consolas,monospace":"system-ui,Arial,sans-serif"}" font-size="${size}" font-weight="${weight}" fill="${color}" text-anchor="${anchor}">${s}</text>`
const label = (x,y,s,c=muted) => text(x,y,s,13,c,650,"start",true)
const title = (x,y,s) => text(x,y,s,21,cream,650)
const path = (d,stroke=gold,w=2,props="")=>`<path d="${d}" stroke="${stroke}" stroke-width="${w}" fill="none" stroke-linecap="round" stroke-linejoin="round" ${props}/>`
const group = (x,y,items) => `<g transform="translate(${x} ${y})">${items}</g>`
const arrow = (x,y,w,color=gold) => path(`M${x} ${y}h${w}m-6 -6l6 6 -6 6`,color)
const down = (x,y,h,color=gold) => path(`M${x} ${y}v${h}m-6 -6l6 6 6 -6`,color)
function figure(id,title,description,draw) {
 for (const small of [false,true]) {
   const [width,height,content]=draw(small)
   const output=`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="title description">
<title id="title">${title}</title><desc id="description">${description}</desc>
<defs><pattern id="grid" width="18" height="18" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="0.9" fill="#35332a"/></pattern></defs>
<rect width="100%" height="100%" rx="18" fill="#171611"/>
<rect width="100%" height="100%" rx="18" fill="url(#grid)"/>
${content}
</svg>\n`
   writeFileSync(new URL(id+(small?"-mobile":"")+".svg",dir),output.replaceAll("><",">\n<"))
 }
}

// Deployment. Each side is a complete alternative with its own process boundary.
const folder = (x,y) => group(x,y,
  path("M1 30V6Q1 3 4 3H17L23 10H45Q48 10 48 13V34H1Z",gold,2.4)+
  `<path d="M1 34L6 15H54L49 35H1Z" fill="${gold}"/>`+
  text(27,61,"data/",16,cream,600,"middle",true))
const chip = (x,y) => group(x,y,box(0,0,34,32,7,gold,gold)+path("M9 10H25M9 16H21M9 22H25","#231900",2.5))
const lanes = server => {
 const color=server?mint:gold
 const heading=server?"Standalone server":"Embedded library"
 let body=label(0,16,server?"02   MULTIPLE CLIENTS":"01   ONE PROCESS",color)+title(0,48,heading)
 if(!server){
   body+=box(0,76,290,130,14,"#2b251a","#916926")+label(16,101,"APPLICATION PROCESS",gold)
   body+=box(15,120,112,65,8,"#1b1914")+text(71,147,"Your app",16,cream,600,"middle")+text(71,168,"SDK call",14,muted,450,"middle")
   body+=arrow(135,153,23)+box(166,120,108,65,8,"#46351b","#7c5e28")+chip(203,128)+text(220,178,"Engine",14,gold,600,"middle")
 }else{
   for(let i=0;i<3;i++){
     body+=box(0,76+48*i,104,35,7,"#232721","#425545")+text(52,99+48*i,"Client "+(i+1),15,cream,550,"middle")
   }
   body+=path("M104 93H122V189H104M104 141H122",mint)+arrow(122,141,24,mint)
   body+=box(154,76,136,130,14,"#1b2b25","#467a65")+label(171,101,"DB SERVER",mint)
   body+=chip(205,116)+text(222,171,"Engine",16,cream,600,"middle")+text(222,191,"one writer",13,muted,500,"middle")
 }
 body+=arrow(299,141,42,color)+folder(354,115)
 return body
}
figure("deployment","Two ways to run EmperorDB","An application can own the database folder directly. Close that handle before letting the standalone server own it for multiple clients.",small=>
 small?[450,502,group(20,12,lanes(false))+path("M20 249H430","#4c473b",1)+group(20,266,lanes(true))]:
 [1000,268,group(38,26,lanes(false))+path("M500 26V242","#4c473b",1)+group(545,26,lanes(true))])

// Data model. The same row values appear in the runnable index, join and sum queries.
const author = box(0,0,204,130)+label(16,26,"TABLE",blue)+title(16,57,"authors")+
 path("M0 72H204","#514b3f",1)+text(16,106,"id  1",15,blue,600,"start",true)+text(116,106,"Ada",18)
const posts = box(0,0,388,210)+label(18,26,"TABLE",gold)+title(18,56,"posts")+
 path("M0 72H388M0 110H388M0 160H388","#514b3f",1)+
 [[18,"author"],[92,"title"],[226,"topic"],[314,"views"]].map(([x,s])=>label(x,97,s)).join("")+
 [0,1].map(i=>text(18,142+i*50,"1",17,blue,650)+text(92,142+i*50,i?"Moonrise":"Night skies",17,i?cream:gold,600)+
 text(226,142+i*50,"Space",16)+text(354,142+i*50,i?"18":"42",18,cream,600,"end",true)).join("")
const settings = box(0,0,234,130)+label(16,26,"BUCKET",mint)+title(16,57,"settings")+
 path("M0 72H234","#514b3f",1)+text(16,106,"cover",16,mint,600,"start",true)+arrow(74,101,21,mint)+text(110,106,"Night skies",17,gold,600)
const total=box(0,0,234,59,10,"#192e26","#40634e")+text(16,36,"Space",16,mint,600)+text(217,36,"60 views",18,cream,650,"end")
figure("records","One transaction across two tables and a bucket","Ada is the author of Night skies and Moonrise. Their 42 and 18 views total 60. The cover key in settings stores Night skies.",small=>
 small?[428,602,group(20,20,author)+path("M224 121H246V169H48V193",blue)+group(20,193,posts)+group(20,439,settings)+
 group(270,439,box(0,0,138,130,10,"#192e26","#40634e")+label(16,26,"TOTAL",mint)+title(16,59,"Space")+text(16,105,"60 views",18,mint,600))]:
 [1000,296,group(35,42,author)+path("M239 143H268V228M268 178H296M268 228H296",blue)+
 group(296,42,posts)+group(730,42,settings)+group(730,193,total)+label(35,219,"AUTHOR ID",blue)+text(35,245,"One writer, two posts",16,muted)])

// The durable boundary is the return from commit, not the next checkpoint.
const stages=[
 ["01","Transaction","Apply related writes","as one change.",blue,"M8 11H28V30H8ZM13 6H33V24M17 1H38V19"],
 ["02","Commit","Wait for the log","to reach disk.",gold,"M4 5H36V29H4ZM10 12H30M10 18H26M10 24H19"],
 ["03","Confirmation","The app can report","a durable write.",mint,"M3 16L15 28L37 4"]
]
figure("commit","How a durable write is confirmed","A transaction makes related changes atomic. Commit waits for the storage sync. On success the application can confirm the write.",small=>{
 let body=""
 stages.forEach(([n,heading,a,b,color,icon],i)=>{
  const panel=box(0,0,276,150,13)+label(20,30,n,color)+group(213,18,path(icon,color,2.3))+
  title(20,67,heading)+text(20,103,a,17,muted)+text(20,127,b,17,muted)
  body+=group(small?22:34+328*i,small?20+196*i:33,panel)
  if(i<2)body+=small?down(160,181+196*i,24):arrow(323+328*i,108,26)
 })
 return small?[320,582,body]:[1000,216,body]
})
