const fs=require('fs'),path=require('path');
const {JSDOM}=require('jsdom');
const root='require('path').join(__dirname,'..','public')';
const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
let pass=0,fail=0; const ok=(n,c)=>{c?pass++:fail++;console.log((c?'PASS':'FAIL')+' '+n)};
(async()=>{
 const dom=new JSDOM(html,{url:'https://app8842237612.tgcloud.ai/',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window;
 Object.defineProperty(w,'crypto',{value:require('crypto').webcrypto}); w.TextEncoder=TextEncoder;
 // seed data lama berbahaya
 w.localStorage.setItem('nava_fbposter_v1',JSON.stringify({rev:5,enabled:true,dryRun:false,accounts:[{id:'a1',nama:'Akun',method:'cookie',cookieStr:'c_user=X;xs=Y',email:'e@x',pass:'rahasia'}],posters:[]}));
 w.localStorage.setItem('nava_ronce_v3',JSON.stringify({users:[{id:'u_davino',name:'Davino Alima',role:'owner',pin:'1234'},{id:'u_m1',name:'MITRA1',role:'mitra',pin:'2468',aktif:true},{id:'u_m2',name:'MITRA2',role:'mitra',pin:'0000',aktif:false}],services:[],jobs:[],transactions:[],tasks:[],log:[],bon:{total:0,remaining:0,history:[]},deposit:{saldo:0,riwayat:[]},hapus:{users:[],tasks:[],services:[]}}));
 const load=f=>w.eval(fs.readFileSync(path.join(root,'assets/js',f),'utf8'));
 // app-lock hash
 load('app-lock.js');
 const h=await w.AppLock._hashPin('saltuji','2468');
 ok('app-lock hash PBKDF2 310k',h.startsWith('pbkdf2:310000:'));
 // fb poster
 w.App={view:'fbpp',toast:()=>{}}; w.Gate={mode:()=>'pemilik',isReady:()=>true,whenReady:()=>Promise.resolve()};
 load('fb-poster.js'); w.FbPosterUI.init();
 const doc=w.FbPosterUI._doc();
 ok('fb kredensial dibuang',!JSON.stringify(doc).includes('c_user')&&!JSON.stringify(doc).includes('rahasia')&&doc.accounts[0].method==='server');
 const srcFb=fs.readFileSync(path.join(root,'assets/js/fb-poster.js'),'utf8');
 ok('fb default mati+dry-run',srcFb.includes('enabled: false')&&srcFb.includes('dryRun: true'));
 ok('fb form tanpa cookie/pass',!srcFb.includes('fbAccCookie')&&!srcFb.includes('fbAccPass'));
 // ronce migrasi
 load('ronce.js'); w.Ronce._muat();
 await new Promise(r=>setTimeout(r,2500));
 const users=w.Ronce._data().users;
 ok('ronce owner tanpa pin',users[0].pin===undefined&&!users[0].pinHash);
 ok('ronce mitra lama ter-hash',!!users[1].pinHash&&users[1].pin===undefined);
 ok('ronce mitra default direset belum aktif',users[2].aktif===false&&!!users[2].pinHash);
 ok('ronce verifikasi PIN benar',await w.Ronce._verifikasiPinMitra(users[1],'2468'));
 ok('ronce verifikasi PIN salah ditolak',!(await w.Ronce._verifikasiPinMitra(users[1],'9999')));
 ok('ronce tidak ada plaintext di storage',!w.localStorage.getItem('nava_ronce_v3').includes('"pin":'));
 // masking + hardcode grep
 const mascim=fs.readFileSync(path.join(root,'assets/js/mascim.js'),'utf8');
 ok('mascim kunci detail password+eye',mascim.includes('id="dLockSecret" type="password"')&&mascim.includes('dLockEye'));
 const all=['mascim.js','mascim-local.js','nava-bank.js','transactions.js','ronce.js'].map(f=>fs.readFileSync(path.join(root,'assets/js',f),'utf8')).join('');
 ok('tidak ada fallback PIN hardcode',!all.includes("'1234'")||all.includes('PIN_LEMAH'));
 ok('tidak ada owner_pin',!all.includes('owner_pin'));
 // syntax semua js
 const {execSync}=require('child_process');
 let syn=true; for(const f of fs.readdirSync(path.join(root,'assets/js'))){try{execSync('node --check '+path.join(root,'assets/js',f))}catch(e){syn=false;console.log('syntax fail',f)}}
 ok('node --check semua js',syn);
 console.log(`\n${pass} PASS ${fail} FAIL`); process.exit(fail?1:0);
})().catch(e=>{console.error(e);process.exit(1)});
