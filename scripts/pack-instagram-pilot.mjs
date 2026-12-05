import {readFile,writeFile,mkdir,copyFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {resolve,dirname} from 'node:path';
import console from 'node:console';
const root=resolve(import.meta.dirname,'..'),out=resolve(root,'.local/instagram-pilot-package'),sha=v=>createHash('sha256').update(v).digest('hex');
const previous=JSON.parse(await readFile(resolve(root,'.local/instagram-worker-package/instagram-worker-manifest.json'),'utf8'));
const target={brand_id:'548dfdfd-6d8c-46fe-aa65-0e1fea4fa0b8',content_id:'4d34dda2-18eb-4f91-9d6c-69d535bd4d55',account_id:'81cd9cfd-f7a8-42cc-a824-4f48a2f23232',provider_account_id:'17841456222140616',subject_id:'29013552911600872',app_id:'2189865605278732',binding_version:1,revision:1,image_id:'d0876a77-e944-4811-a8c9-3940708ff894',image_sha256:'dd776c13dc5e86a1ff3ea7bd0692cb31d91064f3f97cb1c9c7e64687c27e1635',transform_hash:'3e635edbd49f2f5a2e5a0d70610181d9c06423bac291370bdd08ec366917f1b8',text_sha256:'711b042bffc79b4b60daaf4ac5132e264e57a2430cfbe6d08b5b8f1fddda134f',delay_minutes:15};
await mkdir(out,{recursive:true});
const files=['apps/worker/instagram.ts','packages/providers/instagram-media-edge.ts','packages/domain/instagram-pilot-activation.ts','scripts/instagram-pilot.ts'];
const payload={};for(const name of files){const path=resolve(out,name);await mkdir(dirname(path),{recursive:true});await copyFile(resolve(root,name),path);payload[name]=sha(await readFile(path));}
await writeFile(resolve(out,'target.json'),JSON.stringify(target,null,2));payload['target.json']=sha(await readFile(resolve(out,'target.json')));
const manifest={base:{...previous.base_hashes,...previous.new_hashes,'packages/providers/instagram-media-edge.ts':null},payload,nginx_sha256:sha(await readFile(resolve(root,'deploy/sosial.botmoni.com.nginx.conf')))};
await writeFile(resolve(out,'manifest.json'),JSON.stringify(manifest,null,2));
const archive=resolve(root,'.local/instagram-pilot-20261026.tar.gz');
const packed=spawnSync('tar',['-czf',archive,'-C',out,'manifest.json',...Object.keys(payload)],{cwd:root,encoding:'utf8'});if(packed.status!==0)throw new Error('pilot_package_failed');
const hashes={archive_sha256:sha(await readFile(archive)),shell_sha256:sha(await readFile(resolve(root,'deploy/instagram-pilot-owner.sh'))),helper_sha256:sha(await readFile(resolve(root,'deploy/instagram-pilot-admin.py')))};
await writeFile(resolve(root,'.local/instagram-pilot-hashes.json'),JSON.stringify(hashes,null,2));console.log(JSON.stringify({payload_files:Object.keys(payload).length,protected_entries:Object.keys(manifest.base).length,...hashes,staged:false}));
