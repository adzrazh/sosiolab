import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
const files = execFileSync('git',['ls-files','--cached','--others','--exclude-standard','*.md'],{encoding:'utf8'}).trim().split(/\r?\n/).filter(Boolean);
let links = 0;
const errors:string[]=[];
for(const file of files) {
  const text=readFileSync(file,'utf8');
  if((text.match(/^```/gm)||[]).length%2) errors.push(`Code fence tidak seimbang: ${file}`);
  for(const match of text.matchAll(/\]\(([^)]+)\)/g)) {
    const path=match[1].replace(/^<|>$/g,'').split('#')[0];
    if(!path || /^(https?:|mailto:|codex:|[A-Z]:[\\/])/.test(path)) continue;
    links++;
    if(!existsSync(resolve(dirname(file),decodeURIComponent(path)))) errors.push(`Tautan lokal tidak ada: ${file}: ${path}`);
  }
}
if(errors.length) { console.error(errors.join('\n')); process.exitCode=1; }
else console.log(`${files.length} Markdown, ${links} tautan lokal dan code fences lulus.`);
