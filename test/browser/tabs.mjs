// node test/browser/tabs.mjs [chrome|firefox|safari]
// Unselected tab panels use hidden="until-found" where supported: a fragment link
// into one selects its tab (also inside an accordion or another au-tabs) and the
// collapsed panels show no box. Elsewhere they are hidden + inert.
// UI_KIT_WEBDRIVER_MODULE points to an installed selenium-webdriver/index.js.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join,resolve,extname} from 'node:path';
import {chromium} from '../ssr/node_modules/playwright/index.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
const browsers=process.argv[2]?[process.argv[2]]:['chrome','firefox','safari'];
assert.ok(browsers.every(n=>['chrome','firefox','safari'].includes(n)));
const server=createServer(async(req,res)=>{try{
  const file=resolve(root,'.'+new URL(req.url,'http://localhost').pathname);
  if(!file.startsWith(root)){res.writeHead(403).end();return;}
  res.setHeader('Content-Type',extname(file)==='.js'?'text/javascript':'text/html');
  res.end(await readFile(file));
}catch{res.writeHead(404).end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const urls=['source','bundle','min'].flatMap(v=>{
  const path='test/browser/fixtures/tabs-'+v+'.html',http=`http://127.0.0.1:${server.address().port}/`+path;
  return v==='source'?[http]:[http,pathToFileURL(join(root,path)).href];
});
const ready=()=>!!customElements.get('au-tabs')&&!!customElements.get('au-accordion-item');
// Runs in the page; resolves to 'revealed', 'fallback' or a failure description.
const check=async()=>{
  const cases=document.getElementById('cases');
  cases.innerHTML=`
    <au-tabs id="plain"><div class="au-tab-panel" slot="panel" label="One">One</div><div class="au-tab-panel" slot="panel" label="Two"><p id="plain-target">Plain target</p></div></au-tabs>
    <au-tabs id="with-accordion"><div class="au-tab-panel" slot="panel" label="A">A</div><div class="au-tab-panel" slot="panel" label="B"><au-accordion-item id="acc"><span slot="heading">More</span><div slot="content"><p id="accordion-target">Accordion target</p></div></au-accordion-item></div></au-tabs>
    <au-tabs id="outer"><div class="au-tab-panel" slot="panel" label="Outer 1">Outer one</div><div class="au-tab-panel" slot="panel" label="Outer 2"><au-tabs id="inner"><div class="au-tab-panel" slot="panel" label="Inner 1">Inner one</div><div class="au-tab-panel" slot="panel" label="Inner 2"><p id="inner-target">Inner target</p></div></au-tabs></div></au-tabs>
    <p id="bottom" style="margin-top:2000px">Bottom</p>`;
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  await wait(50);
  const log=[];cases.addEventListener('au-tab-change',e=>log.push(e.target.id+':'+e.detail.index));
  const byId=id=>document.getElementById(id);
  const tabsIds=['plain','with-accordion','outer','inner'];
  const done=result=>{history.replaceState(null,'',location.pathname+location.search);cases.innerHTML='';return result;};
  if(!customElements.get('au-tabs').supportsUntilFound){
    const ok=tabsIds.every(id=>{const p=byId(id).querySelectorAll(':scope>.au-tab-panel')[1];return p.getAttribute('hidden')===''&&p.inert;});
    return done(ok?'fallback':'bad fallback');
  }
  for(const id of tabsIds){
    const p=byId(id).querySelectorAll(':scope>.au-tab-panel')[1],s=getComputedStyle(p);
    if(p.getAttribute('hidden')!=='until-found'||p.inert||p.getBoundingClientRect().height!==0||s.borderTopWidth!=='0px'||s.boxShadow!=='none')return done('bad collapsed panel in '+id);
  }
  const visit=async(target,expect)=>{
    location.hash=target;await wait(300);
    const shown=byId(target).checkVisibility();
    const selected=expect.every(([id,index])=>byId(id).selectedIndex===index);
    return shown&&selected?null:target+': '+JSON.stringify({shown,selected:tabsIds.map(id=>byId(id).selectedIndex),log});
  };
  for(const [target,expect] of [['plain-target',[['plain',1]]],['accordion-target',[['with-accordion',1]]],['inner-target',[['outer',1],['inner',1]]]]){
    const failure=await visit(target,expect);if(failure)return done(failure);
  }
  if(!byId('acc').open)return done('accordion inside the panel did not open');
  const expected=['plain:1','with-accordion:1','outer:1','inner:1'];
  if(JSON.stringify([...log].sort())!==JSON.stringify(expected.sort()))return done('events: '+log.join());
  // Revealed panels follow later selection again.
  byId('plain').selectedIndex=0;
  if(byId('plain').querySelectorAll('.au-tab-panel')[1].getAttribute('hidden')!=='until-found')return done('revealed panel did not collapse again');
  return done('revealed');
};
const results=[];
try{
  if(browsers.includes('chrome')){
    const browser=await chromium.launch({channel:'chrome',headless:true});
    try{
      const page=await browser.newPage({viewport:{width:320,height:700}}),errors=[];
      page.on('pageerror',e=>errors.push(String(e)));
      for(const url of urls){
        await page.goto(url);await page.waitForFunction(ready);
        const found=await page.evaluate(check);
        assert.equal(found,'revealed','Chrome '+url);
        console.log('Chrome '+url.split('/').at(-1)+' '+new URL(url).protocol+' PASS: fragment links reveal unselected, nested tab panels');
      }
      assert.deepEqual(errors,[]);
    }finally{await browser.close();}
  }
  if(browsers.some(n=>n!=='chrome')){
    assert.ok(process.env.UI_KIT_WEBDRIVER_MODULE,'Set UI_KIT_WEBDRIVER_MODULE for Firefox/Safari');
    const moduleURL=pathToFileURL(process.env.UI_KIT_WEBDRIVER_MODULE),{default:webdriver}=await import(moduleURL.href),{default:firefox}=await import(new URL('./firefox.js',moduleURL).href);
    for(const name of browsers.filter(n=>n!=='chrome')){
      let driver;
      try{
        let builder=new webdriver.Builder().forBrowser(name);
        if(name==='firefox')builder=builder.setFirefoxOptions(new firefox.Options().addArguments('-headless'));
        driver=await builder.build();
        for(const url of urls){
          await driver.get(url);await driver.wait(()=>driver.executeScript(ready),3000);
          const found=await driver.executeAsyncScript(`const done=arguments[arguments.length-1];(${check})().then(done,e=>done(String(e)))`);
          assert.ok(['revealed','fallback'].includes(found),name+' '+url+': '+found);
          results.push(name+' '+url.split('/').at(-1)+': '+found);
          console.log(name+' '+url.split('/').at(-1)+' '+new URL(url).protocol+' PASS: '+found);
        }
      }finally{await driver?.quit();}
    }
  }
}finally{server.close();}
