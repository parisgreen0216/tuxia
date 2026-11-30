const sharp=require('sharp');
async function samples(){
 const scene=pose=>Buffer.from(`<svg width="640" height="800"><rect width="640" height="800" fill="#aac4d3"/><rect x="30" y="70" width="190" height="290" fill="#31465f"/><path d="M0 620L640 500V800H0Z" fill="#636b41"/><circle cx="380" cy="240" r="65" fill="#eab59c"/><path d="M330 310L430 310L460 570L300 570Z" fill="#cf3344"/><path d="M340 340L${pose?210:260} ${pose?210:480}M420 340L${pose?540:480} ${pose?240:490}" stroke="#eab59c" stroke-width="40"/><path d="M340 560L310 740M420 560L460 740" stroke="#273849" stroke-width="40"/></svg>`);
 const base=await sharp(scene(false)).png().toBuffer();
 return [base,base,await sharp(base).jpeg({quality:45}).toBuffer(),await sharp(base).resize(320,400).webp().toBuffer(),await sharp(base).composite([{input:Buffer.from('<svg width="640" height="800"><text x="400" y="760" font-size="24" fill="white">Watermark</text></svg>')}]).png().toBuffer(),await sharp(base).extract({left:8,top:8,width:624,height:784}).resize(640,800).png().toBuffer(),await sharp(scene(true)).png().toBuffer(),await sharp(Buffer.from('<svg width="640" height="800"><rect width="640" height="800" fill="#212"/><circle cx="130" cy="540" r="120" fill="yellow"/><path d="M500 0L640 600L200 160Z" fill="green"/></svg>')).png().toBuffer()];
}
module.exports={samples};
