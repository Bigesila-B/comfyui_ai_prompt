const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const base = process.env.COMFYUI_URL || 'http://127.0.0.1:8188';
const vue = process.env.LAYOUT_RENDERER !== 'canvas';
const output = process.env.LAYOUT_TEST_OUTPUT || require('node:os').tmpdir();
fs.mkdirSync(output, { recursive:true });
let testBrowser;

(async () => {
    const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? {executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE} : {}) });
    testBrowser = browser;
    const page = await browser.newPage({ viewport: { width: 1500, height: 1500 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => { errors.push(error.message); console.log('PAGE_ERROR',error.message); });
    await page.route('**/*', async route => {
        const req = route.request();
        const url = new URL(req.url());
        const pathname = url.pathname.replace(/^\/api(?=\/)/, '');
        if (url.origin !== base) return route.abort();
        if (url.pathname.endsWith('/ai-prompt/chat')) return route.fulfill({json:{response:'模拟生成的新提示词'}});
        if (!['GET', 'HEAD'].includes(req.method())) return route.fulfill({ status: 200, json: {} });
        if (pathname === '/settings') return route.fulfill({json:{'Comfy.VueNodes.Enabled':vue}});
        if (pathname === '/history') return route.fulfill({json:{}});
        if (pathname === '/extensions') return route.fulfill({ json: ['/extensions/comfyui_ai_prompt/ai_prompt.js'] });
        if (url.pathname.startsWith('/extensions/comfyui_ai_prompt/')) {
            const filename = path.basename(url.pathname);
            if (['ai_prompt.js', 'layout.js','ai_prompt.css'].includes(filename)) return route.fulfill({ contentType:filename.endsWith('.css')?'text/css':'text/javascript', body: fs.readFileSync(path.join(root, 'web', filename), 'utf8') });
        }
        return route.continue();
    });
    await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => window.LiteGraph?.registered_node_types?.AIChatPrompt, { timeout: 60000 });
    await page.waitForTimeout(3000);
    await page.waitForFunction(expected => LiteGraph.vueNodesMode === expected, vue);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    for (const close of await page.getByText('Close', {exact:true}).all()) {
        if (await close.isVisible()) await close.click({force:true});
    }
    await page.evaluate(async () => {
        const { app } = await import('/scripts/app.js');
        window.layoutTestApp = app;
        app.graph.clear();
        const node = LiteGraph.createNode('AIChatPrompt');
        window.layoutTestNode = node;
        node.pos = [140, 180];
        app.graph.add(node);
        app.canvas.ds.scale = 1;
        app.canvas.ds.offset = [0, 0];
        app.graph.setDirtyCanvas(true, true);
    });
    await page.waitForTimeout(500);
    await page.screenshot({path:path.join(output,'debug.png'),fullPage:true});
    await page.getByRole('separator', { name: '调整系统提示词高度', exact: true }).waitFor({timeout:5000});
    await page.waitForTimeout(300);
    const read = () => page.evaluate(() => ({
        size: [...layoutTestNode.size],
        heights: { ...layoutTestNode.properties.ai_prompt_layout },
        widgets: layoutTestNode.widgets.map(w => ({name: w.name, type: w.type, y: w.y, height: w.computedHeight})),
    }));
    const start = await read();
    await page.screenshot({ path: path.join(output, 'initial.png'), fullPage: true });
    const handle = page.getByRole('separator', { name: '调整系统提示词高度', exact: true });
    let box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 90, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    const dragged = await read();
    assert(Math.abs(dragged.heights.system_template - start.heights.system_template - 90) <= 2);
    assert(Math.abs(dragged.heights.question - start.heights.question) <= 2);
    assert(dragged.size[1] > start.size[1]);
    await page.evaluate(() => {
        layoutTestNode.setSize([400, 10000]);
        layoutTestNode.setSize([400, 700]);
    });
    await page.waitForTimeout(200);
    const small = await read();
    assert(small.size[1] < start.size[1]);
    assert(small.heights.system_template >= 90);
    assert(small.heights.result >= 110);
    await page.evaluate(() => {
        layoutTestApp.canvas.ds.scale = 0.5;
        layoutTestApp.graph.setDirtyCanvas(true, true);
    });
    await page.waitForTimeout(200);
    const beforeZoomDrag = await read();
    box = await handle.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 40, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    const zoomed = await read();
    assert(Math.abs(zoomed.heights.system_template - beforeZoomDrag.heights.system_template - 80) <= 2);
    await page.evaluate(async () => {
        const id = layoutTestNode.id;
        const serialized = layoutTestApp.graph.serialize();
        await layoutTestApp.loadGraphData(serialized);
        window.layoutTestNode = layoutTestApp.graph.getNodeById(id);
    });
    await page.waitForTimeout(300);
    const restored = await read();
    for (const key of Object.keys(zoomed.heights)) assert(Math.abs(restored.heights[key]-zoomed.heights[key]) <= 1);
    const keyboard = page.getByRole('separator', { name: '调整生成结果（可修改）高度', exact: true });
    await keyboard.focus();
    await keyboard.press('ArrowDown');
    const keyed = await read();
    assert.equal(keyed.heights.result, restored.heights.result + 10);
    await page.evaluate(() => {
        layoutTestApp.canvas.ds.scale = 1;
        layoutTestApp.graph.setDirtyCanvas(true, true);
        layoutTestNode.widgets.find(w=>w.name==='恢复默认布局').callback();
    });
    await page.waitForTimeout(200);
    const reset = await read();
    assert.deepEqual(reset.heights, {system_template:110,question:110,result:180,execution_controls:52,image_uploads:130});
    await page.getByRole('textbox', { name:'生成结果（可修改）', exact:true }).fill('保持工作流结果与编辑内容一致');
    assert.equal(await page.evaluate(()=>layoutTestNode.widgets.find(w=>w.name==='result').value), '保持工作流结果与编辑内容一致');
    await page.evaluate(()=>layoutTestNode.widgets.find(w=>w.name==='生成提示词').callback());
    await page.waitForFunction(()=>layoutTestNode.widgets.find(w=>w.name==='result').value==='模拟生成的新提示词');
    await page.waitForFunction(()=>Array.from(document.querySelectorAll('textarea')).some(el=>el.getAttribute('aria-label')==='生成结果（可修改）'&&el.value==='模拟生成的新提示词'));
    const prompt = await page.evaluate(async()=>await layoutTestApp.graphToPrompt());
    const apiNode = Object.values(prompt.output).find(n=>n.class_type==='AIChatPrompt');
    assert.equal(apiNode.inputs.result, '模拟生成的新提示词');
    assert.equal(apiNode.inputs.system_template, 'You are a precise image prompt assistant.');
    assert.equal(apiNode.inputs.question, 'Describe the image as a concise generation prompt.');
    await page.evaluate(async()=>{
        const saved=layoutTestApp.graph.serialize();
        const data=saved.nodes[0];
        delete data.properties.ai_prompt_layout;
        delete data.widgets_values_named;
        data.widgets_values=['OpenAI Chat','http://example.invalid/v1','fake-test-key','test-model','旧工作流系统词','旧工作流问题','旧工作流结果',false,false,'[]'];
        await layoutTestApp.loadGraphData(saved);
        window.layoutTestNode=layoutTestApp.graph.getNodeById(data.id);
    });
    await page.waitForTimeout(200);
    assert.equal(await page.getByRole('textbox',{name:'生成结果（可修改）',exact:true}).inputValue(),'旧工作流结果');
    assert.equal(await page.evaluate(()=>layoutTestNode.widgets.find(w=>w.name==='model').value),'test-model');
    assert.equal(await page.evaluate(()=>layoutTestNode.widgets.find(w=>w.name==='api_key').value),'fake-test-key');
    const workspaceBox = await page.locator('.ai-prompt-workspace').boundingBox();
    await page.screenshot({ path:path.join(output, `layout-${vue?'vue':'canvas'}.png`), clip:{x:Math.max(0,workspaceBox.x-20),y:Math.max(0,workspaceBox.y-260),width:workspaceBox.width+40,height:workspaceBox.height+330} });
    await page.evaluate(()=>{const template=LiteGraph.createNode('AIPromptTemplate');layoutTestApp.graph.clear();template.pos=[140,180];layoutTestApp.graph.add(template);window.layoutTestTemplate=template;});
    const templateHandle = page.getByRole('separator',{name:'调整系统提示词模板高度',exact:true});
    await templateHandle.waitFor();
    await page.waitForTimeout(100);
    const templateBefore = await templateHandle.evaluate(el=>el.parentElement.getBoundingClientRect().height);
    const templateBox = await templateHandle.boundingBox();
    await page.mouse.move(templateBox.x+templateBox.width/2,templateBox.y+templateBox.height/2);
    await page.mouse.down();
    await page.mouse.move(templateBox.x+templateBox.width/2,templateBox.y+templateBox.height/2+60,{steps:5});
    await page.mouse.up();
    await page.waitForTimeout(100);
    const templateAfter = await templateHandle.evaluate(el=>el.parentElement.getBoundingClientRect().height);
    assert(Math.abs(templateAfter-templateBefore-60)<=2);
    console.log(`PASS (${vue?'vue':'canvas'}): per-panel drag, outer shrink, zoom, reload, keyboard, reset, editor sync, API values, template drag`);
    assert.deepEqual(errors,[]);
    console.log('PAGE_ERRORS', JSON.stringify(errors));
    await browser.close();
})().catch(async error => { console.error(error); await testBrowser?.close(); process.exitCode = 1; });
