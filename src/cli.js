#!/usr/bin/env node
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const sharp = require('sharp');

const formats={webp:'webp',avif:'avif',jpg:'jpeg',jpeg:'jpeg',png:'png'};
const extensions=new Set(['.jpg','.jpeg','.png','.webp','.avif','.tif','.tiff','.gif','.bmp']);
const args=process.argv.slice(2);const rootArg=args.find(arg=>!arg.startsWith('--'));
const option=(name,fallback=null)=>{const index=args.indexOf(`--${name}`);return index<0?fallback:args[index+1]||fallback;};
const has=name=>args.includes(`--${name}`);
const presets={auto:86,balanced:78,aggressive:60,lossless:100};
const preset=(option('preset','balanced')||'balanced').toLowerCase();const quality=presets[preset]??78;
const outputFormat=has('webp')?'webp':has('avif')?'avif':null;
const variantWidths=(option('variants','')||'').split(',').map(Number).filter(n=>Number.isInteger(n)&&n>0);

function usage(){console.log('PixelTrim CLI\nUsage: npm run pixeltrim -- <folder-or-image> [--preset auto|balanced|aggressive|lossless] [--webp|--avif] [--variants 480,768,1280] [--watch]');}
async function listImages(target){
  const stat=await fsp.stat(target);if(stat.isFile())return [target];const results=[];
  async function walk(folder){for(const entry of await fsp.readdir(folder,{withFileTypes:true})){if(entry.name.startsWith('.')||['node_modules','.git','dist','pixeltrim-optimized'].includes(entry.name))continue;const file=path.join(folder,entry.name);if(entry.isDirectory())await walk(file);else if(extensions.has(path.extname(file).toLowerCase())&&!entry.name.includes('.min.'))results.push(file);}}
  await walk(target);return results;
}
async function optimize(file,root){
  try{
    const metadata=await sharp(file,{animated:true}).metadata();const format=outputFormat||formats[metadata.format]||'webp';
    if(preset==='lossless'&&format==='jpeg')throw new Error('JPEG cannot be lossless; choose --webp, --avif, or --preset balanced.');
    const ext=({jpeg:'.jpg',webp:'.webp',avif:'.avif',png:'.png'})[format];
    const relative=path.relative(root,file);const stem=path.basename(file,path.extname(file));
    const output=path.join(root,'pixeltrim-optimized',path.dirname(relative),`${stem}${ext}`);await fsp.mkdir(path.dirname(output),{recursive:true});
    let target=output;if(await fsp.access(target).then(()=>true).catch(()=>false)){let n=2;while(await fsp.access(path.join(path.dirname(output),`${stem}-${n}${ext}`)).then(()=>true).catch(()=>false))n++;target=path.join(path.dirname(output),`${stem}-${n}${ext}`);}
    let pipeline=sharp(file,{animated:true}).rotate();if(metadata.width>3000)pipeline=pipeline.resize({width:3000,withoutEnlargement:true});
    if(format==='jpeg')pipeline=pipeline.jpeg({quality,mozjpeg:true});else if(format==='webp')pipeline=pipeline.webp({quality,effort:4,lossless:preset==='lossless'});else if(format==='avif')pipeline=pipeline.avif({quality,effort:4,lossless:preset==='lossless'});else pipeline=pipeline.png({compressionLevel:9,palette:preset!=='lossless'});
    const temp=`${target}.${Date.now()}.tmp${ext}`;await pipeline.toFile(temp);const verified=await sharp(temp).metadata();
    if(!verified.width)throw new Error('output did not verify');
    if((await fsp.stat(temp)).size>=(await fsp.stat(file)).size){await fsp.unlink(temp);console.log(`kept ${path.relative(root,file)} (already optimal)`);return;}
    await fsp.rename(temp,target);const outputs=[target];
    for(const width of [...new Set(variantWidths)].filter(n=>n<Math.min(metadata.width,3000)).sort((a,b)=>a-b)){
      let variant=path.join(path.dirname(target),`${stem}-${width}w.webp`);if(await fsp.access(variant).then(()=>true).catch(()=>false)){let n=2;while(await fsp.access(path.join(path.dirname(target),`${stem}-${width}w-${n}.webp`)).then(()=>true).catch(()=>false))n++;variant=path.join(path.dirname(target),`${stem}-${width}w-${n}.webp`);}const variantTemp=`${variant}.${Date.now()}.tmp.webp`;
      await sharp(file).rotate().resize({width,withoutEnlargement:true}).webp({quality,effort:4}).toFile(variantTemp);await sharp(variantTemp).metadata();await fsp.rename(variantTemp,variant);outputs.push(variant);
    }
    console.log(`optimized ${path.relative(root,file)} → ${path.relative(root,target)} (${outputs.length} output${outputs.length===1?'':'s'})`);
    if(outputs.length>1)console.log(`  srcset: ${outputs.map(output=>`${path.relative(root,output).replaceAll('\\','/')} ${Number((output.match(/-(\d+)w\.webp$/)||[])[1])||verified.width}w`).join(', ')}`);
  }catch(error){console.error(`failed ${file}: ${error.message}`);}
}
async function main(){
  if(!rootArg){usage();process.exitCode=2;return;}
  const root=path.resolve(rootArg);const stat=await fsp.stat(root);const folder=stat.isDirectory()?root:path.dirname(root);
  const processFile=file=>{if(!extensions.has(path.extname(file).toLowerCase())||path.basename(file).includes('.min.'))return;setTimeout(()=>optimize(file,folder),250);};
  for(const file of await listImages(root))await optimize(file,folder);
  if(has('watch')){console.log(`Watching ${folder}. Press Ctrl+C to stop.`);fs.watch(folder,{recursive:true},(_event,name)=>{if(name)processFile(path.join(folder,name.toString()));});}
}
main().catch(error=>{console.error(error.message);usage();process.exitCode=1;});
