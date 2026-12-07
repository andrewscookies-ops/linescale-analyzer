'use strict';

// Dependency-free regression checks. Run with: node tests/crosby-graph.test.cjs
// The VM exposes the actual private module functions without production hooks.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const sourcePath = `${__dirname}/../crosby-report-v1.js`;
const plain = value => JSON.parse(JSON.stringify(value));
const tests = [];
const test = (name, body) => tests.push({ name, body });

function load() {
  const elements = new Map();
  function element(tag = 'div') {
    const listeners = new Map();
    let html = '';
    const node = {
      tagName: tag.toUpperCase(), style: {}, value: '', checked: false, disabled: false,
      textContent: '', dataset: {},
      addEventListener(type, handler) {
        listeners.set(type, [...(listeners.get(type) || []), handler]);
      },
      emit(type, event = {}) {
        for (const handler of listeners.get(type) || []) {
          handler.call(this, { preventDefault() {}, target: this, ...event });
        }
      },
      appendChild(child) { if (child.id) elements.set(child.id, child); },
      insertAdjacentElement(_position, child) { this.appendChild(child); },
      getBoundingClientRect() { return { left: 0, top: 0, width: 1000, height: 400 }; },
      setPointerCapture() {},
      click() { this.emit('click'); },
      open: false,
      showModal() { this.open = true; },
      close() { this.open = false; },
      get innerHTML() { return html; },
      set innerHTML(value) {
        html = value;
        // Only installed controls need DOM nodes; no layout engine is required.
        for (const match of value.matchAll(/<(\w+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)) {
          const child = element(match[1]);
          for (const attr of match[2].matchAll(/([\w-]+)="([^"]*)"/g)) child[attr[1]] = attr[2];
          child.checked = /\bchecked\b/.test(match[2]);
          child.disabled = /\bdisabled\b/.test(match[2]);
          elements.set(child.id, child);
        }
      }
    };
    return node;
  }
  const hero = element('section');
  const document = {
    readyState: 'loading', addEventListener() {},
    getElementById: id => elements.get(id) || null,
    querySelector: selector => selector === 'section.hero' ? hero : null,
    querySelectorAll: () => [], createElement: element
  };
  // Chart.js is the external rendering boundary. Its linear coordinates are
  // enough to exercise real pointer handlers and graph configuration.
  class Chart {
    constructor(canvas, config) {
      this.canvas = canvas; this.data = config.data; this.options = config.options;
      this.width = 1000; this.height = 400;
      this.chartArea = { left: 0, top: 0, right: 1000, bottom: 400, width: 1000, height: 400 };
      this.update();
    }
    update() {
      const { min, max } = this.options.scales.x;
      this.scales = { x: {
        min, max,
        getPixelForValue: value => (value - min) / (max - min) * 1000,
        getValueForPixel: pixel => min + pixel / 1000 * (max - min)
      } };
    }
    destroy() {}
  }
  const source = fs.readFileSync(sourcePath, 'utf8');
  const expose = `globalThis.__crosby = {
    S, project, template, install, parseCrosby, crosbyView, graphConfig,
    refreshCrosbyStats, crosbyAction, refresh, importFiles, reportData, preview, overlay,
    snapCrosbyMarkers: typeof snapCrosbyMarkers === 'function' ? snapCrosbyMarkers : undefined,
    appliedLoadLabel, wordAnchorRows,
    fitCrosbyView, panCrosbyPad, applyCrosbyAxisInputs
  };\n`;
  assert.match(source, /\}\)\(\);\s*$/, 'Expected the module IIFE closing boundary');
  const context = vm.createContext({ document, Chart, console });
  vm.runInContext(source.replace(/\}\)\(\);\s*$/, `${expose}})();`), context, { filename: sourcePath });
  const api = context.__crosby;
  api.install();
  return { ...api, get: id => elements.get(id) };
}

function recording(h, overrides = {}) {
  return {
    name: 'test.csv', id: '1', device: '40554', date: '12-November-2026', originalUnit: 'lb',
    points: [{ x: 0, y: 0 }, { x: 10, y: 3100 }, { x: 12, y: 3200 }, { x: 120, y: 0 }],
    duration: 120, peak: 3200, anchor: 1, title: 'Anchor 1', rating: 'Pending review',
    comments: '', style: { ...h.template(), a: 10, b: 12 }, enabled: true, view: null,
    ...overrides
  };
}
function select(h, t) { h.S.tests = [t]; h.S.current = 0; h.refresh(); return t; }
function snap(h) {
  assert.equal(typeof h.snapCrosbyMarkers, 'function', 'The explicit Snap markers action must exist');
  h.snapCrosbyMarkers();
}
function markerTimes(t) { return [t.style.a, t.style.b]; }
function setTimes(t, a, b) { t.style.a = a; t.style.b = b; }
function drag(h, key, destination, options = {}) {
  const canvas = h.get('csCanvas');
  const valueToPixel = h.S.chart.scales.x.getPixelForValue;
  const base = { pointerId: 1, pointerType: 'mouse', button: 0, clientY: 50,
    altKey: !!options.altKey };
  canvas.emit('pointerdown', { ...base, clientX: valueToPixel(h.S.tests[0].style[key]) });
  canvas.emit('pointermove', { ...base, clientX: valueToPixel(destination) });
  canvas.emit('pointerup', { ...base, clientX: valueToPixel(destination) });
}
function csv(readings = [['08:00:00:000', 0], ['08:00:10:000', 3100], ['08:00:12:000', 3200], ['08:02:00:000', 0]]) {
  return [
    'Start Shift,Datalog Type,Project Details', '1,timed,test',
    'Device,Log Date,Time,Value,Unit',
    ...readings.map(([time, force]) => `40554,12-November-2026,${time},${force},lb`)
  ].join('\n');
}

test('a true blank graph is visible at startup and after all CSVs are cleared', () => {
  const h=load();
  const empty=()=>{
    assert.ok(h.S.chart,'A chart canvas must remain rendered without any CSV');
    assert.deepEqual(plain(h.S.chart.data.datasets),[],
      'The placeholder must contain no synthetic readings or threshold series');
    assert.equal(h.S.chart.$crosby,undefined,'No imported test should be selected');
    assert.equal(h.S.chart.options.scales.x.min,0);
    assert.equal(h.S.chart.options.scales.x.max,60);
    assert.equal(h.S.chart.options.scales.y.min,0);
    assert.equal(h.S.chart.options.scales.y.max,4000);
    assert.equal(h.S.chart.options.scales.x.ticks.stepSize,1);
    assert.equal(h.S.chart.options.scales.x.ticks.autoSkip,false);
    assert.equal(h.S.chart.options.plugins.tooltip.enabled,false);
    assert.equal(h.get('csPrevious').disabled,true);
    assert.equal(h.get('csNext').disabled,true);
    assert.equal(h.get('csExportGraphs').disabled,true);
    assert.match(h.get('csGraphHeading').textContent,/import data to begin/);
    assert.equal(h.get('csStats').textContent,'');
  };
  empty();
  const t=select(h,h.parseCrosby('real.csv',csv()));
  assert.ok(h.S.chart.data.datasets.length>=1,
    'Importing a recording replaces the empty graph with real data');
  h.S.tests=[];h.S.current=0;h.refresh();
  empty();
  assert.equal(h.S.tests.length,0,'Blank graph is a display, not an imported recording');
  assert.deepEqual(plain(h.reportData().tests),[],'Empty placeholder is excluded from reports');
});

test('new recordings open across their full duration without changing markers', () => {
  const h = load(), t = recording(h);
  const before = plain(t.style);
  const view = h.crosbyView(t), config = h.graphConfig(t, 720);
  assert.deepEqual([view.xmin, view.xmax], [0, 120]);
  assert.deepEqual([config.options.scales.x.min, config.options.scales.x.max], [0, 120]);
  assert.deepEqual(plain(t.style), before);
  assert.equal(t.view, null);
});

test('Step 1 View does not redraw or alter the currently selected graph', () => {
  const h=load(),t=select(h,recording(h,{
    view:{xmin:11.123,xmax:32.987,ymin:200,ymax:3600},
    comments:'Manual graph notes'
  }));
  t.style.a=17.12345;t.style.b=27.98765;t.style.bandColor='#aabbcc';
  t.markerManual=true;
  h.refresh();
  const before=plain(h.reportData()),originalChart=h.S.chart;
  const xStart=h.get('csXStart').value,yMax=h.get('csYMax').value;
  // Exercise the actual delegated click path from the View button in Step 1.
  h.get('csRows').emit('click',{target:{
    closest(selector){
      assert.equal(selector,'[data-open]');
      return {dataset:{open:'0'}};
    }
  }});
  assert.equal(h.S.chart,originalChart,'Same-row View should not reconstruct the chart');
  assert.deepEqual(plain(h.reportData()),before,'View must not reset any graph annotations or view limits');
  assert.equal(h.get('csXStart').value,xStart);
  assert.equal(h.get('csYMax').value,yMax);
});

test('switching Step 1 View recordings restores each graph exactly as edited', () => {
  const h=load();
  const first=recording(h,{
    name:'first.csv',id:'1',anchor:1,
    view:{xmin:5.321,xmax:28.45,ymin:180,ymax:3795},
    comments:'First recording'
  });
  const second=recording(h,{
    name:'second.csv',id:'2',anchor:2,
    view:{xmin:1.25,xmax:9.5,ymin:50,ymax:5400},
    comments:'Second recording'
  });
  Object.assign(first.style,{a:6.123456,b:13.98765,band:true,bandColor:'#abbea1',bandAlpha:.4});
  first.markerManual=true;
  Object.assign(second.style,{a:2.75,b:7.125,band:false,above:true});
  second.markerManual=true;
  h.S.tests=[first,second];h.refresh();
  const beforeFirst=plain(first),beforeSecond=plain(second);
  const firstChart=h.S.chart;
  h.get('csRows').emit('click',{target:{closest:()=>({dataset:{open:'1'}})}});
  assert.notEqual(h.S.chart,firstChart,'Viewing another recording must display its own graph');
  assert.equal(h.S.chart.$crosby,second);
  assert.deepEqual([Number(h.get('csXStart').value),Number(h.get('csYMax').value)],[1.25,5400]);
  h.get('csRows').emit('click',{target:{closest:()=>({dataset:{open:'0'}})}});
  assert.equal(h.S.chart.$crosby,first);
  assert.deepEqual([Number(h.get('csXStart').value),Number(h.get('csYMax').value)],[5.321,3795]);
  assert.deepEqual(plain(first),beforeFirst,'First graph settings must survive View navigation');
  assert.deepEqual(plain(second),beforeSecond,'Second graph settings must survive View navigation');
  // Explicit programmatic refreshes (e.g. after loading a preset) must still redraw.
  const active=h.S.chart;
  h.refresh();
  assert.notEqual(h.S.chart,active,'Refresh must remain able to redraw modified data');
});

test('Reset restores full view, detected A/B markers and default shading without clearing data or comments', () => {
  const h=load();
  const points=Array.from({length:45},(_,i)=>({x:i,y:i>=15&&i<=29?3100:25}));
  const t=recording(h,{points,peak:3100,duration:44,anchor:7,
    title:'Test anchor 7',comments:'Retain crew notes',
    style:{...h.template(),a:18,b:24,showA:false,showB:true,band:false,
      above:true,below:true,bandColor:'#ffffff',bandAlpha:.5},
    view:{xmin:14,xmax:33,ymin:100,ymax:3300},markerManual:true});
  const other=recording(h,{name:'other.csv',id:'8',title:'Other anchor',anchor:8,
    style:{...h.template(),a:7,b:9,band:false},view:{xmin:8,xmax:30,ymin:500,ymax:3500}});
  h.S.tests=[t,other];h.S.current=0;h.refresh();
  const untouched=plain({points:t.points,anchor:t.anchor,comments:t.comments,
    name:t.name,otherStyle:other.style,otherView:other.view});
  assert.ok(!h.get('csMarkerSpan'),'There must be no separate side-panel duration widget');
  t.style.showA=true;h.refresh();
  h.crosbyAction('autoscale');
  assert.equal(t.autoScaleTicks,true,'Set up Auto Scale before full Reset');
  h.crosbyAction('reset');
  assert.deepEqual(plain(t.view),{xmin:0,xmax:44,ymin:0,ymax:4000});
  assert.deepEqual(plain(t.style),plain({...h.template(),a:15,b:25}),
    'Reset must restore the original shading and automatically detected 10-second A/B hold');
  assert.equal(t.markerManual,false,'Reset gives control of markers back to auto detection');
  assert.equal(t.autoScaleTicks,false,'Reset leaves Auto Scale-specific tick mode');
  assert.deepEqual([Number(h.get('csMarkerA').value),Number(h.get('csMarkerB').value)],[15,25]);
  assert.equal(h.get('csShowA').checked,true);
  assert.equal(h.get('csShowB').checked,true);
  assert.equal(h.get('csBand').checked,true);
  assert.equal(h.get('csAbove').checked,false);
  assert.equal(h.get('csBelow').checked,false);
  assert.deepEqual([Number(h.get('csXStart').value),Number(h.get('csXEnd').value),
    Number(h.get('csYMin').value),Number(h.get('csYMax').value)],[0,44,0,4000]);
  assert.deepEqual(plain({points:t.points,anchor:t.anchor,comments:t.comments,
    name:t.name,otherStyle:other.style,otherView:other.view}),untouched,
    'Reset must not modify imported recordings, notes, assignment, or other graphs');

  const src=fs.readFileSync(sourcePath,'utf8');
  const css=fs.readFileSync(__dirname+'/../crosby-report-v1.css','utf8');
  assert.match(src,/data-cs-view="reset"[^>]*>Reset<\/button>/);
  assert.doesNotMatch(src,/data-cs-view="reset"[^>]*>Reset \/ Fit<\/button>/);
  assert.match(css,/\.cs-main-tools button\[data-cs-view="reset"\]/,
    'Reset has its own subdued reddish treatment');
  assert.doesNotMatch(src,/class="cs-marker-span"|id="csMarkerSpan"/,
    'The duration label must not appear beside the graph');
  assert.match(src,/var duration=Number\(\(upper-lower\)\.toFixed\(3\)\)\+" s"/,
    'The chart should draw the live interval onto its canvas');
});

test('first chart render and Reset / Fit produce identical axes, tick spacing, and graph state', () => {
  const cases=[
    {name:'short.csv',readings:[
      ['08:00:00:000',0],['08:00:01:000',3100],['08:00:02:000',3250],
      ['08:00:03:000',3150],['08:00:08:000',0]],duration:8},
    {name:'normal.csv',readings:[
      ['08:00:00:000',0],['08:00:10:000',3100],['08:00:12:000',4200],
      ['08:02:00:000',0]],duration:120},
    {name:'long.csv',readings:[
      ['08:00:00:000',0],['08:00:10:000',3100],['08:00:12:000',4600],
      ['08:10:00:000',0]],duration:600}
  ];
  for(const item of cases){
    const h=load(),t=h.parseCrosby(item.name,csv(item.readings));
    select(h,t);
    const state=()=>plain({
      view:t.view,
      x:h.S.chart.options.scales.x,
      y:h.S.chart.options.scales.y,
      marker:t.style,
      inputBounds:['csXStart','csXEnd','csYMin','csYMax'].map(id=>Number(h.get(id).value))
    });
    const first=state();
    assert.deepEqual(first.view,{xmin:0,xmax:item.duration,ymin:0,ymax:4000});
    assert.deepEqual(first.inputBounds,[0,item.duration,0,4000]);
    assert.equal(first.x.ticks.stepSize,item.duration>120?20:item.duration>100?5:1);
    h.crosbyAction('reset');
    const reset=state();
    assert.deepEqual(reset,first,item.name+' must look identical before and after Reset / Fit');
  }
});

test('Advanced Controls and Shading Options stack vertically at the right of the graph', () => {
  const css=fs.readFileSync(`${__dirname}/../crosby-report-v1.css`,'utf8');
  assert.ok(css.includes('.cs-graph-workspace{'), 'Graph and inspector must share a workspace');
  assert.ok(css.includes('grid-template-columns:minmax(0,1fr) minmax(330px,375px)'),
    'Desktop inspector should remain to the right of graph');
  assert.ok(css.includes('.cs-inspector-options{display:grid;grid-template-columns:minmax(0,1fr)'),
    'Advanced and Shading dropdowns must use a single stacked column');
  const source=fs.readFileSync(sourcePath,'utf8');
  const advanced=source.indexOf('<details class="cs-advanced"><summary>Advanced controls</summary>');
  const shading=source.indexOf('<details class="cs-advanced"><summary>Shading options</summary>');
  assert.ok(advanced>=0&&shading>advanced, 'Advanced Controls must appear above Shading Options');
});

test('Show A and Show B are always visible directly below, not inside, Shading Options', () => {
  const source=fs.readFileSync(sourcePath,'utf8');
  const shading=source.indexOf('<details class="cs-advanced"><summary>Shading options</summary>');
  const shadingEnd=source.indexOf(" '</details>',",shading);
  const below=source.indexOf('<div class="cs-markers-below-shading"',shadingEnd);
  const showA=source.indexOf('id="csShowA"',below);
  const showB=source.indexOf('id="csShowB"',below);
  const resetAB=source.indexOf('id="csWindow"',below);
  const inspectorEnd=source.indexOf(" '</aside>',",shadingEnd);
  assert.ok(shading>=0&&shadingEnd>shading&&below>shadingEnd,
    'A/B controls must be after the closed Shading details, not inside that dropdown');
  assert.ok(showA>below&&showB>showA&&resetAB>showB&&inspectorEnd>resetAB,
    'Both marker controls and their Reset A/B action must stay in the inspector');
  assert.equal((source.match(/id="csShowA"/g)||[]).length,1);
  assert.equal((source.match(/id="csShowB"/g)||[]).length,1);
  const css=fs.readFileSync(__dirname+'/../crosby-report-v1.css','utf8');
  assert.match(css,/\.cs-markers-below-shading/);
  const h=load(),t=select(h,recording(h));
  const before=plain(t.view),oldA=t.style.a,oldB=t.style.b;
  const showAInput=h.get('csShowA'),showBInput=h.get('csShowB');
  showAInput.checked=false;showAInput.emit('input');
  assert.equal(t.style.showA,false,'Moved Show A still toggles visibility');
  showBInput.checked=false;showBInput.emit('input');
  assert.equal(t.style.showB,false,'Moved Show B still toggles visibility');
  assert.equal(t.style.a,oldA);
  assert.equal(t.style.b,oldB);
  assert.deepEqual(plain(t.view),before,'Moving marker visibility controls does not change the graph view');
  assert.ok(h.get('csWindow'),'Reset A/B remains available alongside marker controls');
});

test('Graph View stays collapsed inside Advanced Controls beside Shading Options', () => {
  const source=fs.readFileSync(sourcePath,'utf8');
  const options=source.indexOf('<div class="cs-inspector-options">');
  const advanced=source.indexOf('<details class="cs-advanced"><summary>Advanced controls</summary>',options);
  const panel=source.indexOf('<section class="cs-axis-controller"',advanced);
  const bounds=source.indexOf('id="csXStart"',panel);
  const yBounds=source.indexOf('id="csYMax"',panel);
  const advancedEnd=source.indexOf(" '</details>',",advanced);
  const shading=source.indexOf('<details class="cs-advanced"><summary>Shading options</summary>',advancedEnd);
  assert.ok(options>=0&&advanced>options&&panel>advanced&&bounds>panel&&yBounds>bounds&&advancedEnd>yBounds,
    'Graph View and editable X/Y controls must be inside Advanced Controls');
  assert.ok(shading>advancedEnd,
    'Shading Options must remain a separate sibling dropdown at the same level');
  assert.doesNotMatch(source,/<details class="cs-advanced" open><summary>Advanced controls/,
    'Advanced Controls must be collapsed by default');
});

test('compact axis pad and editable X/Y limits stay synchronized with chart', () => {
  const h=load(),t=select(h,recording(h));
  const source=fs.readFileSync(sourcePath,'utf8');
  assert.match(source,/class="cs-graph-workspace"/);
  assert.match(source,/class="cs-graph-inspector"/);
  assert.match(source,/class="cs-inspector-options"/);
  assert.match(source,/data-cs-pan="up"/);
  assert.match(source,/data-cs-pan="down"/);
  assert.match(source,/data-cs-pan="left"/);
  assert.match(source,/data-cs-pan="right"/);
  assert.ok(source.indexOf('id="csTarget"')<source.indexOf('id="csGraphPanel"'));
  assert.doesNotMatch(source,/Crosby Straightpoint · distinct workflow/);

  const set=(id,v)=>{h.get(id).value=String(v);};
  set('csXStart',20);set('csXEnd',40);set('csYMin',100);set('csYMax',2500);
  h.applyCrosbyAxisInputs();
  assert.deepEqual(plain(t.view),{xmin:20,xmax:40,ymin:100,ymax:2500});
  assert.deepEqual([h.S.chart.options.scales.x.min,h.S.chart.options.scales.x.max,
    h.S.chart.options.scales.y.min,h.S.chart.options.scales.y.max],[20,40,100,2500]);
  h.panCrosbyPad('left');
  assert.deepEqual(plain(t.view),{xmin:18,xmax:38,ymin:100,ymax:2500});
  h.panCrosbyPad('right');
  assert.deepEqual(plain(t.view),{xmin:20,xmax:40,ymin:100,ymax:2500});
  h.panCrosbyPad('up');
  assert.deepEqual(plain(t.view),{xmin:20,xmax:40,ymin:340,ymax:2740});
  h.panCrosbyPad('down');
  assert.deepEqual(plain(t.view),{xmin:20,xmax:40,ymin:100,ymax:2500});
  assert.equal(Number(h.get('csYMax').value),2500);
  set('csYMax',50);
  h.applyCrosbyAxisInputs();
  assert.deepEqual(plain(t.view),{xmin:20,xmax:40,ymin:100,ymax:2500},
    'Invalid typed bounds should not alter graph');
  h.crosbyAction('reset');
  assert.deepEqual(plain(t.view),{xmin:0,xmax:120,ymin:0,ymax:4000});
  assert.deepEqual([Number(h.get('csXStart').value),Number(h.get('csXEnd').value),
    Number(h.get('csYMin').value),Number(h.get('csYMax').value)],[0,120,0,4000]);
});

test('Reset A/B only adjusts markers and leaves custom X and Y bounds intact', () => {
  const h=load();
  const points=[{x:0,y:0},...Array.from({length:12},(_,i)=>({x:i+1,y:3100})),{x:20,y:0}];
  const custom={xmin:3,xmax:18,ymin:200,ymax:3600};
  const t=select(h,recording(h,{points,duration:20,view:custom}));
  t.markerManual=true; t.style.a=4; t.style.b=7;
  h.get('csWindow').click();
  assert.deepEqual(plain(t.view),custom,'A/B reset must not behave like Reset / Fit');
  assert.deepEqual(markerTimes(t),[1,11]);
  assert.deepEqual([Number(h.get('csXStart').value),Number(h.get('csXEnd').value),
    Number(h.get('csYMin').value),Number(h.get('csYMax').value)],[3,18,200,3600]);
});

test('default import hides A/B markers unless the full required hold was measured', () => {
  const h = load();
  const shortHold = h.parseCrosby('hold.csv', csv());
  assert.deepEqual(markerTimes(shortHold), [0, 10]);
  assert.equal(shortHold.style.showA, false);
  assert.equal(shortHold.style.showB, false);
  const low = h.parseCrosby('low.csv', csv([['08:00:00:000', 0], ['08:00:08:000', 200]]));
  assert.deepEqual(markerTimes(low), [0, 8]);
  assert.equal(low.style.showA, false);
  assert.equal(low.style.showB, false);
});

test('explicit views survive graph construction and Focus A–B remains available', () => {
  const h = load(), view = { xmin: 3, xmax: 27, ymin: 200, ymax: 4500 };
  const t = select(h, recording(h, { view }));
  assert.deepEqual(plain(h.crosbyView(t)), view);
  const cfg = h.graphConfig(t);
  assert.deepEqual([cfg.options.scales.x.min, cfg.options.scales.x.max], [3, 27]);
  h.crosbyAction('focus');
  assert.ok(t.view.xmin <= 10 && t.view.xmax >= 12 && t.view.xmax - t.view.xmin < 120);
  assert.deepEqual(markerTimes(t), [10, 12]);
});

test('Word Report Content fields live only inside an on-demand modal', () => {
  const source = fs.readFileSync(sourcePath, 'utf8');
  assert.match(source, /<h3 id="csFullReportHeading">Word Report Content<\/h3>/);
  assert.doesNotMatch(source, /Editable Word report content/);
  assert.equal((source.match(/id="csProjectFields"/g) || []).length, 1);
  const modal = source.indexOf('<dialog id="csFullReportDialog"');
  const fields = source.indexOf('<div class="cs-fields" id="csProjectFields">');
  assert.ok(modal >= 0 && fields > modal, 'Project input boxes belong inside complete-report modal');
  const h = load();
  const dialog = h.get('csFullReportDialog');
  assert.equal(dialog.open, false, 'No report fields visible initially');
  h.get('csOpenFullReport').click();
  assert.equal(dialog.open, true, 'Full report button must open variable-input prompt');
  h.get('csCancelFullReport').click();
  assert.equal(dialog.open, false);
});

test('download area contains only the two Word actions, without footnotes or setup tools', () => {
  const source=fs.readFileSync(sourcePath,'utf8');
  const start=source.indexOf('<div class="cs-panel cs-download-panel">');
  const finish=source.indexOf('<dialog id="csFullReportDialog"',start);
  assert.ok(start>=0 && finish>start,'Find the complete download panel');
  const panel=source.slice(start,finish);
  assert.match(panel,/id="csExportGraphs"/);
  assert.match(panel,/id="csOpenFullReport"/);
  assert.doesNotMatch(panel,/The minimum-load line|The original LineScale workflow|Save or restore setup|csSavePreset|csLoadPreset|csPresetFile/);
  assert.doesNotMatch(source,/function savePreset|function loadPreset|csSavePreset|csLoadPreset|csPresetFile/);
  const h=load();
  assert.ok(h.get('csExportGraphs'));
  assert.ok(h.get('csOpenFullReport'));
  assert.equal(h.get('csSavePreset'),undefined);
  assert.equal(h.get('csLoadPreset'),undefined);
});

test('Crosby workflow defaults to graph-only Word and removes PDF and page-count controls', () => {
  const h = load(), source = fs.readFileSync(sourcePath,'utf8');
  assert.ok(h.get('csExportGraphs'));
  assert.ok(h.get('csOpenFullReport'));
  assert.equal(h.get('csExportGraphs').disabled,true);
  assert.equal(h.get('csOpenFullReport').disabled,true);
  for(const removed of ['csPerPage','csExportFormat','csExportContent','csExport','csProjectDetails']) {
    assert.ok(h.get(removed)==null,removed+' should not appear on screen');
  }
  assert.doesNotMatch(source,/async function exportPDF|function renderFullPDFIntro|jsPDF|id="csPerPage"|value="pdf"/);
  assert.match(source,/var per=3;/);
  assert.match(source,/downloadWord\("graphs","csExportGraphs"\)/);
  assert.match(source,/downloadWord\("complete","csExportFullReport"\)/);
  assert.match(source,/<button type="button" class="cs-primary cs-download-main" id="csExportGraphs">Download Graphs \(Word\)<\/button>/);
  const t=select(h,recording(h));
  assert.equal(h.get('csExportGraphs').disabled,false);
  assert.equal(h.get('csOpenFullReport').disabled,false);
  assert.deepEqual(plain(t.style),plain(recording(h).style));
});

test('tan A/B band is enabled by default but shading controls stay collapsed', () => {
  const h=load(),style=plain(h.template()),source=fs.readFileSync(sourcePath,'utf8');
  assert.equal(style.band,true);
  assert.equal(style.bandColor,'#D2B48C');
  assert.equal(style.bandAlpha,.25);
  assert.equal(style.above,false);
  assert.equal(style.below,false);
  assert.match(source,/<details class="cs-advanced"><summary>Shading options<\/summary>/);
  assert.ok(h.get('csBand'));
  assert.equal(h.get('csBand').checked,true);
  assert.equal(h.get('csBandColor').value,'#D2B48C');
  assert.ok(h.get('csStyleAll'),'Original shading features must remain available');
  assert.ok(h.get('csClearStyle'),'Clear shading must remain available');
});

test('Graph View has only controls, with no explanatory text or wheel/pinch axis selector', () => {
  const src=fs.readFileSync(sourcePath,'utf8'),css=fs.readFileSync(__dirname+'/../crosby-report-v1.css','utf8');
  const advanced=src.indexOf('<details class="cs-advanced"><summary>Advanced controls</summary>');
  const graphView=src.indexOf('<section class="cs-axis-controller"',advanced);
  const zoom=src.indexOf('class="cs-zoom-row"',graphView);
  const sectionEnd=src.indexOf(" '</section>',",graphView);
  assert.ok(advanced>=0 && graphView>advanced && zoom>graphView && sectionEnd>zoom,
    'Arrow pad, X/Y bounds and zoom controls belong in Advanced Graph View');
  assert.ok(css.includes('.cs-zoom-buttons'), 'Zoom pair should remain styled inside Graph View');
  assert.doesNotMatch(src,/Tap arrows or edit bounds|cs-pad-help|Wheel\/pinch axes|csViewAxis/);
  assert.equal(src.includes('data-cs-view="in"'),true);
  assert.equal(src.includes('data-cs-view="out"'),true);
  assert.doesNotMatch(src,/cs-main-tools[^\n]*data-cs-view="in"/);
  const h=load(),t=select(h,recording(h, {view:{xmin:0,xmax:120,ymin:0,ymax:4000}}));
  const before=plain(t.style);
  h.crosbyAction('in');
  assert.deepEqual(plain(t.view),{xmin:12,xmax:108,ymin:400,ymax:3600});
  h.crosbyAction('out');
  assert.deepEqual(plain(t.view),{xmin:0,xmax:120,ymin:0,ymax:4000});
  assert.deepEqual(plain(t.style),before,'Zoom must not move markers or alter shading');
});

test('each example preserves the realistic shape but varies 10–15 s lead-in and 12–15 s passing hold', () => {
  const h=load(),seenNames=new Set(),seenCurves=new Set(),examples=[];
  for(let j=0;j<24;j++){
    h.get('csDemo').click();
    const t=h.S.tests.at(-1),ys=t.points.map(p=>p.y),profile=t.demoProfile;
    assert.equal(h.S.current,j,'Loading an example must immediately display the newly added curve');
    assert.ok(t&&t.title.includes('NOT a test'));
    assert.ok(!seenNames.has(t.name),'Every example must have its own name for navigation');
    seenNames.add(t.name);
    const fingerprint=ys.join(',');
    assert.ok(!seenCurves.has(fingerprint),'Examples must show recognizably different measurement curves');
    seenCurves.add(fingerprint);
    assert.ok(profile.lowSeconds>=10&&profile.lowSeconds<=15,
      'Pre-pull lead-in must vary from 10 to 15 seconds');
    assert.ok(profile.holdSeconds>=12&&profile.holdSeconds<=15,
      'Hold length must vary from 12 to 15 seconds');
    assert.ok(profile.riseSeconds>=17&&profile.riseSeconds<=22);
    assert.ok(profile.releaseSeconds>=4&&profile.releaseSeconds<=6);
    assert.deepEqual(plain(t.points.map(p=>p.x)),
      Array.from({length:t.points.length},(_,i)=>i),'Examples must use real 1-second samples');
    const low=ys.slice(0,profile.lowSeconds);
    assert.ok(low.every(y=>y>=15&&y<=35),'Lead-in stays around 25 lb');
    const rampEnd=profile.lowSeconds+profile.riseSeconds;
    assert.ok(ys[rampEnd]>3000,'Gradual pull must reach the required load');
    const rampMiddle=ys[profile.lowSeconds+Math.floor(profile.riseSeconds/2)];
    assert.ok(rampMiddle>1100&&rampMiddle<2000,'Pull preserves its eased ascent');
    assert.ok(t.peak>=3050&&t.peak<=3180,'Peak remains close to 3,100 lb');
    const qualifying=t.points.filter(p=>p.y>=h.project.minimum);
    const first=qualifying[0].x,last=qualifying.at(-1).x;
    assert.equal(last-first,profile.holdSeconds,
      'Measured uninterrupted time above 3,000 lb must equal the selected 12–15 second hold');
    assert.equal(qualifying.length,profile.holdSeconds+1,
      'Every 1 Hz reading during the qualifying hold must remain above 3,000 lb');
    assert.ok(ys[last+1]<h.project.minimum,'First unloading sample must end the qualifying hold');
    assert.ok(ys[last+profile.releaseSeconds]<=35,
      'Release reaches about 25 lb within 4–6 seconds');
    assert.equal(t.style.showA,true,'Every example must qualify for marker A');
    assert.equal(t.style.showB,true,'Every example must qualify for marker B');
    assert.equal(t.style.a,first,'A marker must begin at the first passing measurement');
    assert.equal(t.style.b,first+h.project.hold,
      'B marker must mark the requested 10-second interval inside the passing hold');
    assert.ok(t.style.b<=last,'B must remain inside the passing hold');
    assert.ok(!h.get('csStats').innerHTML.includes('No qualifying'),
      'Examples must not display a failed hold warning');
    examples.push({t,profile});
  }
  assert.equal(h.S.tests.length,24);
  assert.equal(seenCurves.size,24);
  assert.equal(seenNames.size,24);
  const last=h.S.tests.at(-1);
  h.get('csNext').click();
  assert.equal(h.S.current,0,'Next wraps from last example to the first');
  assert.notEqual(h.S.chart.$crosby,last,'Navigation should visibly switch to a different curve');
  h.get('csPrevious').click();
  assert.equal(h.S.chart.$crosby,last,'Previous returns to the last example');
  assert.ok(examples.every(({t})=>t.style.showA&&t.style.showB));
  const original=plain(last.view);
  h.crosbyAction('autoscale');
  assert.equal(last.view.xmax-last.view.xmin,30,'Auto Scale still focuses around a passing hold');
  assert.ok(original.xmax>30,'Full example stays visibly wider than Auto Scale');
});

test('demo button respects 50-recording limit while preserving all generated examples', () => {
  const h=load();
  for(let i=0;i<50;i++)h.get('csDemo').click();
  const names=h.S.tests.map(t=>t.name);
  assert.equal(new Set(names).size,50,'The 50 examples must each have a distinct CSV name');
  assert.ok(h.S.tests.every(t=>t.style.showA&&t.style.showB),
    'Every example must pass the default minimum-load and hold-duration checks');
  h.get('csDemo').click();
  assert.equal(h.S.tests.length,50);
  assert.deepEqual(plain(h.S.tests.map(t=>t.name)),plain(names));
  assert.match(h.get('csStatus').textContent,/50-recording limit/);
});

test('Previous, Next, Auto Scale, and Reset / Fit scroll with the sticky graph', () => {
  const source=fs.readFileSync(sourcePath,'utf8');
  const css=fs.readFileSync(__dirname+'/../crosby-report-v1.css','utf8');
  const workspace=source.indexOf('<div class="cs-graph-workspace">');
  const plot=source.indexOf('<div class="cs-plot-column">',workspace);
  const toolbar=source.indexOf('class="cs-toolbar cs-main-tools"',plot);
  const graph=source.indexOf('class="cs-chart"',toolbar);
  const inspector=source.indexOf('<aside class="cs-graph-inspector"',graph);
  assert.ok(workspace>=0&&plot>workspace&&toolbar>plot&&graph>toolbar&&inspector>graph,
    'The entire navigation toolbar must precede the graph INSIDE its sticky plot column');
  const controls=source.slice(toolbar,graph);
  for(const button of ['id="csPrevious"','id="csNext"','data-cs-view="autoscale"','data-cs-view="reset"'])
    assert.ok(controls.includes(button),button+' must stay with the graph');
  assert.equal((source.match(/class="cs-toolbar cs-main-tools"/g)||[]).length,1);
  assert.match(css,/\.cs-plot-column\{min-width:0;position:sticky;top:12px\}/,
    'Plot column must stick to the viewport while the inspector is scrolled');
  const h=load();
  const first=recording(h,{id:'1',name:'first.csv',anchor:1});
  const second=recording(h,{id:'2',name:'second.csv',anchor:2});
  h.S.tests=[first,second];h.refresh();
  h.get('csNext').click();
  assert.equal(h.S.current,1,'Next must remain operational in the sticky toolbar');
  h.get('csPrevious').click();
  assert.equal(h.S.current,0,'Previous must remain operational in the sticky toolbar');
});

test('main graph toolbar only shows essential controls and zoom adapts time markings', () => {
  const h=load(),source=fs.readFileSync(sourcePath,'utf8');
  assert.match(source,/class="cs-toolbar cs-main-tools"/);
  assert.doesNotMatch(source,/data-cs-view="focus"|data-cs-view="left"|data-cs-view="right"|data-cs-view="up"|data-cs-view="down"/);
  assert.match(source,/<details class="cs-advanced"><summary>Advanced controls<\/summary>/);
  assert.doesNotMatch(source,/id="csSnapMarkers"/);
  assert.match(source,/id="csWindow"/);
  assert.match(source,/Drag a marker to snap live to recorded measurements/);
  const wide=recording(h,{view:{xmin:0,xmax:120,ymin:0,ymax:4000}});
  const narrow=recording(h,{view:{xmin:10,xmax:10.8,ymin:0,ymax:4000}});
  const wideStep=h.graphConfig(wide,720).options.scales.x.ticks.stepSize;
  const narrowStep=h.graphConfig(narrow,720).options.scales.x.ticks.stepSize;
  assert.ok(wideStep>1,'Long 120-second windows should have fewer gridlines');
  assert.equal(narrowStep,.05);
  assert.ok(narrowStep<wideStep);
});

test('Auto Scale restores 0–4,000 lb while centering time around A/B markers', () => {
  const h = load(), t = select(h, recording(h, {
    view: { xmin: 0, xmax: 120, ymin: 200, ymax: 6000 }
  }));
  Object.assign(t.style, { a: 25, b: 35, showA: true, showB: true });
  const styleBefore = plain(t.style), pointsBefore = t.points;
  h.crosbyAction('autoscale');
  assert.deepEqual(plain(t.view), { xmin: 15, xmax: 45, ymin: 0, ymax: 4000 });
  assert.deepEqual([h.S.chart.options.scales.y.min, h.S.chart.options.scales.y.max], [0, 4000]);
  assert.deepEqual(plain(t.style), styleBefore);
  assert.equal(t.points, pointsBefore);

  // Keep the requested window inside the recorded time span at either edge.
  setTimes(t, 100, 110);
  h.crosbyAction('autoscale');
  assert.deepEqual(plain(t.view), { xmin: 90, xmax: 120, ymin: 0, ymax: 4000 });
  setTimes(t, 5, 15);
  h.crosbyAction('autoscale');
  assert.deepEqual(plain(t.view), { xmin: 0, xmax: 30, ymin: 0, ymax: 4000 });
  setTimes(t, 35, 25);
  h.crosbyAction('autoscale');
  assert.deepEqual(plain(t.view), { xmin: 15, xmax: 45, ymin: 0, ymax: 4000 });

  // Hidden markers must not silently change the existing view.
  t.style.showA = false;
  const previousView = plain(t.view);
  h.crosbyAction('autoscale');
  assert.deepEqual(plain(t.view), previousView);
});

test('anchor table applied load uses configured minimum, never graph peaks', () => {
  const h=load();
  const first=recording(h,{title:"Anchor 1",peak:3795,rating:"Pending review"});
  const second=recording(h,{title:"Anchor 2",peak:5168,rating:"Pass",id:"2"});
  const rows3000=plain(h.wordAnchorRows([first,second]));
  assert.deepEqual(rows3000[0],["Anchor # and Location","Rating","Applied Load","Measuring Device","Sheet#"]);
  assert.equal(h.appliedLoadLabel(),">3,000 lbs");
  assert.deepEqual(rows3000.slice(1).map(row=>row[2]),[">3,000 lbs",">3,000 lbs"]);
  assert.equal(rows3000[1][1],"Pending review");
  assert.equal(rows3000[2][1],"Pass");
  assert.match(rows3000[1][3],/Crosby Straightpoint Tensionmeter/);
  h.project.minimum=4250;
  assert.equal(h.appliedLoadLabel(),">4,250 lbs");
  assert.deepEqual(plain(h.wordAnchorRows([first,second])).slice(1).map(row=>row[2]),[">4,250 lbs",">4,250 lbs"]);
  assert.equal(first.peak,3795);
  assert.equal(second.peak,5168);
});

test('Word layout preserves original TAG branding, black text, gray bars and hyperlink', () => {
  const source=fs.readFileSync(sourcePath,'utf8');
  assert.match(source,/tagBrandedHeader\(d,logo\)/);
  assert.match(source,/tagLogoBytes\(\)/);
  assert.match(source,/ExternalHyperlink/);
  assert.match(source,/https:\/\/www\.theadventureguild\.com/);
  assert.match(source,/fill:"BFBFBF"/);
  assert.match(source,/font:"Calibri",size:48,bold:true/);
  assert.match(source,/font:"Calibri",size:22/);
  assert.match(source,/size:20,color:"000000"/);
  assert.match(source,/Inspection Documentation Report/);
  assert.match(source,/tagTable\(d,wordAnchorRows\(tests\)/);
});

test('A/B tags and duration bracket sit entirely above the plot while tracking marker edits', () => {
  const h=load(),t=recording(h,{duration:120,
    style:{...h.template(),a:20,b:30,showA:true,showB:true}});
  const labels=[],lines=[],rects=[];
  let clipped=0;
  const ctx={
    save(){},restore(){},beginPath(){},rect(){},clip(){clipped++;},setLineDash(){},
    moveTo(x,y){lines.push(['move',x,y]);},lineTo(x,y){lines.push(['line',x,y]);},
    stroke(){},fillRect(x,y,w,h){rects.push({x,y,w,h});},
    fillText(str,x,y){labels.push({str,x,y});},
    measureText(str){return {width:str.length*7};}
  };
  const ca={left:0,right:1000,top:80,bottom:400};
  const chart={
    $crosby:t,ctx,chartArea:ca,
    scales:{x:{getPixelForValue(x){return x/120*1000;}},y:{}}
  };
  const config=h.graphConfig(t,720);
  assert.ok(config.options.layout.padding.top>=24,
    'Chart must reserve extra space above the plotted data for marker tags');
  h.overlay(chart,'markers');
  assert.equal(clipped,0,'Marker annotations must not be clipped to the plot rectangle');
  assert.deepEqual(labels.map(l=>l.str),['A','B','10 s'],
    'Existing A/B tags and their duration must all be drawn');
  assert.ok(labels.every(l=>l.y<ca.top),'All marker text must appear above graph bounds');
  assert.ok(rects.every(p=>p.y>=0&&p.y+p.h<=ca.top),
    'Marker badges and duration background must sit entirely in top margin');
  assert.ok(Math.abs(labels[2].x-(20+30)/2/120*1000)<1e-9,
    'Duration must be centered horizontally between A and B');
  assert.equal(labels[0].y,ca.top-10,'A label should touch the top plot border');
  assert.equal(labels[1].y,labels[0].y,'B must be level with A');
  assert.equal(labels[2].y,labels[0].y,'Duration must be level with A and B');
  assert.ok(lines.length>=6,'A/B marker lines and duration bracket must be drawn');
  assert.ok(lines.some(l=>l[0]==='move'&&Math.abs(l[1]-(20/120*1000+12))<1e-9&&l[2]===labels[0].y),
    'Connector must start outside the A badge, not cross its label');
  assert.ok(lines.some(l=>l[0]==='line'&&Math.abs(l[1]-(30/120*1000-12))<1e-9&&l[2]===labels[1].y),
    'Connector must end outside the B badge');
  assert.ok(!h.get('csMarkerSpan'),'No duplicate side-panel duration indicator');
  t.style.a=19;t.style.b=31;
  labels.length=0;h.overlay(chart,'markers');
  assert.equal(labels.at(-1).str,'12 s','Moving either marker must update canvas label');
  t.style.showA=false;
  labels.length=0;h.overlay(chart,'markers');
  assert.deepEqual(labels.map(l=>l.str),['B'],'Duration bracket requires both markers');
  t.style.showA=true;
  t.style.a=1.3;t.style.b=1.32;
  chart.scales.x.getPixelForValue=x=>(x-1.29)/.04*1000;
  labels.length=0;h.overlay(chart,'markers');
  assert.equal(labels.at(-1).str,'0.02 s','Subsecond marker intervals retain exact labels');
  t.style.b=1.3;
  labels.length=0;h.overlay(chart,'markers');
  assert.deepEqual(labels.map(l=>l.str),['A','B'],
    'Coincident markers must not draw a misleading interval');
});

test('A–B statistics show 0.02 and 0.001 seconds rather than rounding them away', () => {
  const h = load(), t = recording(h);
  for (const [a, b, expected] of [[1.3, 1.32, 0.02], [1, 1.001, 0.001]]) {
    setTimes(t, a, b); h.refreshCrosbyStats(t);
    const match = h.get('csStats').innerHTML.match(/A–B markers:\s*<strong>([\d.]+) s/);
    assert.ok(match, 'A–B duration must be present in the displayed statistics');
    assert.equal(Number(match[1]), expected);
  }
});

test('A and B badge labels above plot remain draggable with snapping and Alt free positioning', () => {
  const h=load(),t=select(h,recording(h,{
    points:Array.from({length:11},(_,x)=>({x,y:3100})),
    duration:10,view:{xmin:0,xmax:10,ymin:0,ymax:4000}
  }));
  setTimes(t,2,8);h.refresh();
  const chart=h.S.chart,c=h.get('csCanvas'),px=chart.scales.x.getPixelForValue;
  chart.chartArea={left:0,right:1000,top:80,bottom:400,width:1000,height:320};
  const above={pointerType:'mouse',button:0,clientY:70};
  c.emit('pointermove',{...above,pointerId:21,clientX:px(2)});
  assert.equal(c.style.cursor,'ew-resize','Hovering an A tag must show the dragging cursor');
  c.emit('pointerdown',{...above,pointerId:21,clientX:px(2)});
  assert.equal(h.S.gesture?.type,'marker','Clicking the label above chart bounds must grab a marker');
  assert.equal(h.S.gesture?.key,'a','Grabbing A must select only A');
  c.emit('pointermove',{...above,pointerId:21,clientX:px(3.2)});
  assert.equal(t.style.a,3,'Dragging above plot snaps A to 1 Hz measurement times');
  assert.equal(Number(h.get('csMarkerA').value),3);
  c.emit('pointerup',{...above,pointerId:21,clientX:px(3.2)});
  assert.equal(t.style.b,8,'Dragging A must not shift B');

  c.emit('pointerdown',{...above,pointerId:22,clientX:px(8)});
  assert.equal(h.S.gesture?.key,'b','Clicking B tag above chart bounds selects B');
  c.emit('pointermove',{...above,pointerId:22,clientX:px(7.25),altKey:true});
  assert.ok(Math.abs(t.style.b-7.25)<1e-9,'Alt/Option preserves exact freely dragged seconds');
  c.emit('pointerup',{...above,pointerId:22,clientX:px(7.25),altKey:true});
  assert.ok(Math.abs(t.style.b-7.25)<1e-9);
  assert.equal(t.markerManual,true);

  const last=plain(markerTimes(t));
  c.emit('pointerdown',{...above,pointerId:23,clientY:54,clientX:px(3)});
  assert.equal(h.S.gesture,null,
    'Clicking the rest of the top margin should not grab or pan the graph');
  c.emit('pointermove',{...above,pointerId:23,clientY:54,clientX:px(4)});
  assert.deepEqual(plain(markerTimes(t)),last);
});

test('A and B snap continuously to nearest 1 Hz readings before mouse release', () => {
  const h=load(),t=select(h,recording(h,{
    points:Array.from({length:11},(_,x)=>({x,y:3100})),
    duration:10,view:{xmin:0,xmax:10,ymin:0,ymax:4000}
  }));
  setTimes(t,2,8);h.refresh();
  const chart=h.S.chart,canvas=h.get('csCanvas'),px=chart.scales.x.getPixelForValue;
  const p={pointerId:17,pointerType:'mouse',button:0,clientY:50,altKey:false};
  canvas.emit('pointerdown',{...p,clientX:px(2)});
  canvas.emit('pointermove',{...p,clientX:px(3.2)});
  assert.equal(t.style.a,3,'A should show 3 seconds during the drag');
  assert.equal(Number(h.get('csMarkerA').value),3,'Marker input should update live');
  canvas.emit('pointermove',{...p,clientX:px(3.8)});
  assert.equal(t.style.a,4,'A should jump to 4 seconds as cursor crosses midpoint');
  canvas.emit('pointermove',{...p,clientX:px(4.5)});
  assert.equal(t.style.a,4,'Halfway ties choose the earlier measured second');
  assert.equal(t.style.b,8,'Dragging A must not move B');
  canvas.emit('pointerup',{...p,clientX:px(4.5)});
  assert.equal(t.style.a,4,'Release should not cause a second jump');
  assert.deepEqual(plain(t.view),{xmin:0,xmax:10,ymin:0,ymax:4000});
  const q={...p,pointerId:18};
  canvas.emit('pointerdown',{...q,clientX:px(8)});
  canvas.emit('pointermove',{...q,clientX:px(6.65)});
  assert.equal(t.style.b,7,'B should snap live to its nearest second');
  assert.equal(Number(h.get('csMarkerB').value),7,'B input should reflect the live position');
  canvas.emit('pointerup',{...q,clientX:px(6.65)});
  assert.equal(t.style.b,7);
  assert.equal(t.markerManual,true);
});

test('Alt/Option temporarily disables live snapping without disabling typing', () => {
  const h=load(),t=select(h,recording(h,{
    points:Array.from({length:11},(_,x)=>({x,y:3100})),
    duration:10,view:{xmin:0,xmax:10,ymin:0,ymax:4000}
  }));
  setTimes(t,2,8);h.refresh();
  const c=h.get('csCanvas'),px=h.S.chart.scales.x.getPixelForValue;
  const mouse={pointerId:19,pointerType:'mouse',button:0,clientY:50};
  c.emit('pointerdown',{...mouse,clientX:px(2)});
  c.emit('pointermove',{...mouse,clientX:px(3.45),altKey:true});
  assert.ok(Math.abs(t.style.a-3.45)<1e-12,'Holding Alt should place A freely while moving');
  c.emit('pointerup',{...mouse,clientX:px(3.45),altKey:true});
  assert.ok(Math.abs(t.style.a-3.45)<1e-12,'Alt precision should survive release');
  const input=h.get('csMarkerA');input.value='2.123456789';
  input.emit('input',{target:input});
  assert.equal(t.style.a,2.123456789,'Typed marker values should retain full precision');
});

test('Alt-dragging keeps fractional seconds and clamps only to recording bounds', () => {
  const h = load(), t = select(h, recording(h, { duration: 10 }));
  setTimes(t, 2, 8); h.refresh();
  drag(h, 'a', 2.123456789, { altKey: true });
  assert.ok(Math.abs(t.style.a - 2.123456789) < 1e-12, `Fraction was changed to ${t.style.a}`);
  assert.equal(Number(h.get('csMarkerA').value), t.style.a);
  drag(h, 'a', -1, { altKey: true }); assert.equal(t.style.a, 0);
  drag(h, 'b', 11, { altKey: true }); assert.equal(t.style.b, 10);
});

test('marker fields accept arbitrary fractions; Reset A/B restores detected hold', () => {
  const h = load();
  assert.equal(h.get('csMarkerA').step, 'any');
  assert.equal(h.get('csMarkerB').step, 'any');
  assert.ok(h.get('csWindow'));
  assert.equal(h.get('csWindow').disabled, true);
  assert.equal(h.get('csSnapMarkers'), undefined, 'No dedicated Snap button should be present');
  const points = [{ x:0,y:0 }, ...Array.from({length:12},(_,i)=>({x:i+1,y:3100})), {x:20,y:0}];
  const t = select(h, recording(h, {points,duration:20}));
  setTimes(t, 5.3, 6.2);
  t.markerManual=true;
  assert.equal(h.get('csWindow').disabled,false);
  h.get('csWindow').click();
  assert.deepEqual(markerTimes(t), [1,11]);
  assert.equal(t.markerManual,false);
  assert.equal(t.style.showA,true);
  assert.equal(t.style.showB,true);
});

test('ordinary dragging snaps to recorded timestamps; Alt permits precise fractional times', () => {
  const h=load(),t=select(h,recording(h,{
    points:Array.from({length:11},(_,x)=>({x,y:3000})),
    duration:10,
    view:{xmin:0,xmax:10,ymin:0,ymax:4000}
  }));
  setTimes(t,2,8);h.refresh();
  drag(h,'a',4.04);
  assert.equal(t.style.a,4,'Drop 0.04 seconds from a sample should snap to measured reading');
  drag(h,'a',4.123456789,{altKey:true});
  assert.ok(Math.abs(t.style.a-4.123456789)<1e-12,'Off-sample fractional placement must remain precise');
  assert.equal(Number(h.get('csMarkerA').value),t.style.a);
  assert.equal(t.style.b,8,'Dragging A must not move B');
});

test('live dragging snaps to actual fractional recorded sample times', () => {
  const h=load(),t=select(h,recording(h,{
    points:[0,0.125,0.375,1].map(x=>({x,y:3100})),
    duration:1,
    view:{xmin:0,xmax:1,ymin:0,ymax:4000}
  }));
  setTimes(t,0.125,0.375);h.refresh();
  drag(h,'a',0.373);
  assert.equal(t.style.a,0.375);
  assert.equal(t.style.b,0.375);
});

test('Snap safely handles no selected recording and an empty sample list', () => {
  const h = load();
  assert.doesNotThrow(() => snap(h));
  const t = recording(h, { points: [], duration: 10 });
  setTimes(t, 1.23, 4.56); h.S.tests = [t];
  const before = plain(t);
  assert.doesNotThrow(() => snap(h));
  assert.deepEqual(plain(t), before);
});

test('Snap uses existing timestamps across missing seconds', () => {
  const h = load(), t = select(h, recording(h, {
    points: [0, 2, 7, 8, 10].map(x => ({ x, y: 1000 })), duration: 10
  }));
  setTimes(t, 4, 6); snap(h);
  assert.deepEqual(markerTimes(t), [2, 7]);
});

test('equidistant samples snap to the earlier timestamp independently', () => {
  const h = load(), t = select(h, recording(h, {
    points: [0, 2, 7, 8, 10].map(x => ({ x, y: 1000 })), duration: 10
  }));
  setTimes(t, 1, 7.5); snap(h);
  assert.deepEqual(markerTimes(t), [0, 7]);
});

test('Snap preserves reversed marker order and allows coincident markers', () => {
  const h = load(), t = select(h, recording(h, {
    points: [0, 2, 7, 8, 10].map(x => ({ x, y: 1000 })), duration: 10
  }));
  setTimes(t, 8.6, 1.8); snap(h);
  assert.deepEqual(markerTimes(t), [8, 2]);
  setTimes(t, 1.8, 2.2); snap(h);
  assert.deepEqual(markerTimes(t), [2, 2]);
});

test('decimal midpoint ties consistently choose the earlier recorded sample', () => {
  const h = load(), t = select(h, recording(h, {
    points: [0, 0.1, 0.3, 1].map(x => ({ x, y: 1000 })), duration: 1
  }));
  setTimes(t, 0.2, 0.20000001); snap(h);
  assert.deepEqual(markerTimes(t), [0.1, 0.3]);
});

test('Snap keeps fractional recorded timestamps rather than rounding to seconds', () => {
  const h = load(), t = select(h, recording(h, {
    points: [0, 0.125, 0.375, 1].map(x => ({ x, y: 1000 })), duration: 1
  }));
  setTimes(t, 0.21, 0.31); snap(h);
  assert.deepEqual(markerTimes(t), [0.125, 0.375]);
});

test('Snap handles endpoints and a single recorded timestamp', () => {
  const h = load(), t = select(h, recording(h, {
    points: [0, 2, 10].map(x => ({ x, y: 1000 })), duration: 10
  }));
  setTimes(t, -20, 50); snap(h);
  assert.deepEqual(markerTimes(t), [0, 10]);
  t.points = [{ x: 2, y: 1000 }]; setTimes(t, 0, 9); snap(h);
  assert.deepEqual(markerTimes(t), [2, 2]);
});

test('Snap changes only selected marker positions and refreshes their controls', () => {
  const h = load(), t = recording(h, {
    view: { xmin: 2, xmax: 22, ymin: 300, ymax: 4300 }, rating: 'Pass',
    comments: 'Reviewed observation', title: 'North anchor'
  });
  Object.assign(t.style, { a: 9.5, b: 12.4, showA: false, band: true, above: true, below: true, aboveScope: 'markers' });
  const other = recording(h, { name: 'other.csv', id: '2', anchor: 2 });
  h.S.tests = [t, other]; h.refresh();
  // Snap intentionally switches the selected test into manual-marker mode.
  t.markerManual = true;
  const points = t.points, view = plain(t.view), otherBefore = plain(other);
  const reportWithoutMarkers = () => {
    const report = plain(h.reportData());
    delete report.tests[0].style.a; delete report.tests[0].style.b;
    return report;
  };
  const before = reportWithoutMarkers();
  snap(h);
  assert.deepEqual(markerTimes(t), [10, 12]);
  assert.deepEqual([Number(h.get('csMarkerA').value), Number(h.get('csMarkerB').value)], [10, 12]);
  assert.equal(t.points, points);
  assert.deepEqual(plain(t.view), view);
  assert.deepEqual(plain(other), otherBefore);
  assert.deepEqual(reportWithoutMarkers(), before);
});

test('markers remain freely draggable after a one-time Snap action', () => {
  const h = load(), t = select(h, recording(h, {
    points: [0, 2, 8, 10].map(x => ({ x, y: 1000 })), duration: 10,
    view: { xmin: 0, xmax: 10, ymin: 0, ymax: 4000 }
  }));
  setTimes(t, 2.2, 7.8); snap(h);
  drag(h, 'a', 4.123456789, { altKey: true });
  assert.ok(Math.abs(t.style.a - 4.123456789) < 1e-12);
  assert.equal(t.style.b, 8);
  assert.deepEqual(plain(t.view), { xmin: 0, xmax: 10, ymin: 0, ymax: 4000 });
});

test('all Crosby graphs use horizontal 250-lb gridlines up to 10,000 lb with readable Y labels', () => {
  const h=load(),blank=h.S.chart;
  assert.equal(blank.options.scales.y.min,0);
  assert.equal(blank.options.scales.y.max,4000,'An empty chart defaults to 4,000 lb');
  const ticks=blank.options.scales.y.ticks;
  assert.equal(ticks.stepSize,250,'Draw a gridline for each 250 lb');
  assert.equal(ticks.precision,0);
  assert.equal(ticks.autoSkip,false,'Do not drop the intermediate 250-lb gridlines');
  assert.ok(ticks.maxTicksLimit>=17,'16 divisions must generate all 17 boundary ticks');
  assert.equal(ticks.callback.call({min:0,max:4000},250),'');
  for(let value=0;value<=4000;value+=500){
    assert.equal(ticks.callback.call({min:0,max:4000},value),value.toLocaleString());
  }
  assert.equal(ticks.callback.call({min:0,max:2000},250),'250');
  assert.equal(ticks.callback.call({min:0,max:10000},500),'');
  assert.equal(ticks.callback.call({min:0,max:20000},1000),'');
  assert.equal(ticks.callback.call({min:0,max:20000},2000),'2,000');
  assert.equal(ticks.callback.call({min:0,max:10000},250),'',
    'Labels are sparse even though each 250-lb gridline remains');
  assert.equal(ticks.callback.call({min:0,max:10000},1000),'1,000');
  assert.equal(ticks.callback.call({min:0,max:10000},10000),'10,000');
  assert.equal(ticks.callback.call({min:0,max:10000},1000.5),'');
  const light=blank.options.scales.y.grid.color({tick:{value:250}});
  const major=blank.options.scales.y.grid.color({tick:{value:1000}});
  assert.notEqual(light,major,'Quarter-kip gridlines should be visually lighter than major increments');

  const t=select(h,h.parseCrosby('250lb-grid.csv',csv()));
  assert.equal(t.view.ymax,4000,'Imported charts start with the same Y maximum');
  assert.equal(h.S.chart.options.scales.y.ticks.stepSize,250);
  assert.equal(h.S.chart.options.scales.y.ticks.autoSkip,false);
  t.style.a=10;t.style.b=20;t.style.showA=true;t.style.showB=true;
  h.crosbyAction('autoscale');
  assert.equal(t.view.ymax,4000,'Auto Scale must use the updated force range');
  assert.equal(h.S.chart.options.scales.y.ticks.stepSize,250);
  h.crosbyAction('reset');
  assert.equal(t.view.ymax,4000,'Reset restores the 0–4,000 lb view');
  assert.equal(h.S.chart.options.scales.y.ticks.stepSize,250);
  const config=h.graphConfig(t,1200);
  assert.equal(config.options.scales.y.max,4000,'Word exports retain the 4,000 lb default range');
  assert.equal(config.options.scales.y.ticks.stepSize,250,'Word graphs retain 250 lb divisions');

  t.view={xmin:0,xmax:120,ymin:500,ymax:1500};h.refresh();
  const custom=h.S.chart.options.scales.y.ticks;
  assert.equal(custom.stepSize,250,'Manually zoomed-in force views preserve the 250 lb grid');
  assert.equal(custom.callback.call({min:500,max:1500},750),'750');
  t.view={xmin:0,xmax:120,ymin:0,ymax:10000};h.refresh();
  assert.equal(h.S.chart.options.scales.y.ticks.stepSize,250);
  assert.ok(h.S.chart.options.scales.y.ticks.maxTicksLimit>=41);
  for(const ymax of [10001,20000,30000]){
    t.view={xmin:0,xmax:120,ymin:0,ymax};h.refresh();
    assert.equal(h.S.chart.options.scales.y.ticks.stepSize,500);
    assert.equal(h.graphConfig(t,1200).options.scales.y.ticks.stepSize,500);
  }
});

test('default Crosby graph shows integer-second and integer-pound labels, without decimal ticks', () => {
  const h=load();
  const t=select(h,h.parseCrosby('example-whole-seconds.csv',csv()));
  const x=h.S.chart.options.scales.x.ticks;
  const y=h.S.chart.options.scales.y.ticks;
  assert.ok(x.stepSize>1,'The full 120-second view uses coarser increments');
  assert.equal(x.precision,0);
  assert.equal(y.precision,0);
  assert.equal(x.callback.call({min:0,max:120},20),'20');
  assert.equal(x.callback.call({min:0,max:120},20.5),'',
    'Default display must not label fractional seconds');
  assert.equal(y.callback(1000),'1,000');
  assert.equal(y.callback(1000.5),'',
    'Default force axis must not label fractional pounds');
  h.crosbyAction('reset');
  assert.equal(h.S.chart.options.scales.x.ticks.precision,0);
  assert.ok(h.S.chart.options.scales.x.ticks.stepSize>1);
  h.crosbyAction('in');
  assert.equal(h.S.chart.options.scales.x.ticks.precision,0,
    'Regular zoom must keep whole-second ticks');
  const detailed=h.graphConfig(recording(h,{view:{xmin:10,xmax:10.8,ymin:0,ymax:4000}}),720);
  const dt=detailed.options.scales.x.ticks;
  assert.ok(dt.stepSize<1);
  assert.equal(dt.precision,3);
  assert.equal(dt.callback.call({min:10,max:10.8},10.25),'10.25',
    'Fractions remain visible under a 1-second zoom');
});

test('Auto Scale adds one-second gridlines while labeling every two seconds only', () => {
  const h=load(),t=select(h,recording(h,{
    view:{xmin:0,xmax:120,ymin:0,ymax:4000}
  }));
  Object.assign(t.style,{a:25,b:35,showA:true,showB:true});
  const ordinary=h.S.chart.options.scales.x.ticks;
  assert.ok(ordinary.stepSize>1,'More than 100 seconds uses coarser ticks');
  assert.equal(ordinary.autoSkip,true,'Long views retain adaptive tick density');
  assert.equal(ordinary.callback.call({min:0,max:120},17),'17',
    'Longer graph views retain readable integer second labels');

  h.crosbyAction('autoscale');
  assert.deepEqual(plain(t.view),{xmin:15,xmax:45,ymin:0,ymax:4000});
  assert.equal(t.autoScaleTicks,true);
  const ticks=h.S.chart.options.scales.x.ticks;
  assert.equal(ticks.stepSize,1,'Gridline interval remains exactly one second');
  assert.equal(ticks.autoSkip,false,'Auto Scale must not skip every other gridline');
  assert.ok(ticks.maxTicksLimit>=32,'Chart tick generator must keep every second');
  const tickLabels=Array.from({length:31},(_,i)=>{
    const v=i+15;
    return {second:v,label:ticks.callback.call({min:15,max:45},v)};
  });
  assert.deepEqual(
    tickLabels.filter(x=>x.label!=='').map(x=>x.second),
    [16,18,20,22,24,26,28,30,32,34,36,38,40,42,44],
    'Auto Scale labels only even seconds, with blank labels for odd gridlines');
  assert.equal(ticks.callback.call({min:15,max:45},20),'20');
  assert.equal(ticks.callback.call({min:15,max:45},21),'');

  const cfg=h.graphConfig(t,720);
  assert.equal(cfg.options.scales.x.ticks.autoSkip,false,'Exported graph uses Auto Scale grid');
  const resized={scales:{x:{min:15,max:45}},options:cfg.options};
  cfg.options.onResize(resized,{width:350});
  assert.equal(resized.options.scales.x.ticks.autoSkip,false,'Resize must keep one-second grid');
  assert.equal(resized.options.scales.x.ticks.stepSize,1);
  assert.ok(resized.options.scales.x.ticks.maxTicksLimit>=32);

  h.refresh();
  assert.equal(h.S.chart.options.scales.x.ticks.autoSkip,false,
    'Reopening the same graph must preserve selected Auto Scale grid');
  h.crosbyAction('reset');
  const restored=h.S.chart.options.scales.x.ticks;
  assert.equal(t.autoScaleTicks,false);
  assert.equal(restored.autoSkip,true,'Reset / Fit restores original normal ticks');
  assert.equal(restored.callback.call({min:0,max:120},17),'17');

  h.crosbyAction('autoscale');
  h.crosbyAction('in');
  assert.equal(t.autoScaleTicks,false,'Manual zoom exits Auto Scale tick styling');
  assert.equal(h.S.chart.options.scales.x.ticks.autoSkip,false,
    'Zooming below 100 s must preserve every vertical one-second gridline');
});

test('one-second vertical gridlines persist up to 100 seconds, with adaptive labels and longer-view spacing', () => {
  const h=load(),t=recording(h,{view:{xmin:0,xmax:100,ymin:0,ymax:4000}});
  for(const [span,width] of [[20,160],[30,720],[100,350],[100,1200]]){
    t.view={xmin:0,xmax:span,ymin:0,ymax:4000};
    const ticks=h.graphConfig(t,width).options.scales.x.ticks;
    assert.equal(ticks.stepSize,1,'Each view at or below 100 seconds must show a line each second');
    assert.equal(ticks.precision,0,'Seconds must not acquire decimal labels');
    assert.equal(ticks.autoSkip,false,'Chart.js must not skip the 1-second gridlines');
    assert.ok(ticks.maxTicksLimit>=span+1,'Tick generator must retain the complete grid');
    assert.equal(ticks.callback.call({min:0,max:span},0),'0');
    assert.equal(ticks.callback.call({min:0,max:span},1.5),'');
    if(span===100)assert.equal(ticks.callback.call({min:0,max:span},1),'',
      'For dense charts, hide some numbers while retaining all gridlines');
  }
  for(const span of [100.01,120,180,600]){
    t.view={xmin:0,xmax:span,ymin:0,ymax:4000};
    const ticks=h.graphConfig(t,720).options.scales.x.ticks;
    assert.ok(ticks.stepSize>1,'Over 100 s must use larger grid increments');
    assert.equal(ticks.autoSkip,true,'Long recordings can hide crowded ticks');
  }
  const selected=select(h,recording(h,{duration:100,view:{xmin:0,xmax:100,ymin:0,ymax:4000}}));
  assert.equal(h.S.chart.options.scales.x.ticks.stepSize,1);
  assert.equal(h.S.chart.options.scales.x.ticks.autoSkip,false);
  h.crosbyAction('in');
  assert.equal(h.S.chart.options.scales.x.ticks.stepSize,1);
  h.crosbyAction('out');
  assert.equal(h.S.chart.options.scales.x.ticks.stepSize,1);
  h.crosbyAction('reset');
  assert.equal(h.S.chart.options.scales.x.ticks.stepSize,1);
  const resized={scales:{x:{min:0,max:100}},options:h.graphConfig(selected,720).options};
  resized.options.onResize(resized,{width:280});
  assert.equal(resized.options.scales.x.ticks.stepSize,1);
  assert.equal(resized.options.scales.x.ticks.autoSkip,false);
});

test('adaptive tick spacing and sample dots still respond to zoom and width', () => {
  const h = load(), t = recording(h, { view: { xmin: 0, xmax: 16, ymin: 0, ymax: 4000 } });
  const config = h.graphConfig(t, 720), radius = config.data.datasets[0].pointRadius;
  assert.equal(config.options.scales.x.ticks.stepSize, 1);
  assert.equal(h.graphConfig(t, 160).options.scales.x.ticks.stepSize, 1);
  assert.equal(radius({ chart: { scales: { x: { min: 0, max: 16 } } } }), 3);
  assert.equal(radius({ chart: { scales: { x: { min: 0, max: 45 } } } }), 1.6);
  assert.equal(radius({ chart: { scales: { x: { min: 0, max: 120 } } } }), 0);
  const chart = { scales: { x: { min: 0, max: 120 } }, options: config.options };
  config.options.onResize(chart, { width: 720 });
  assert.ok(chart.options.scales.x.ticks.stepSize>1,'120-second views should use wider-than-second grid spacing');
});

test('imports preserve duplicate sample times, skip repeated files, and stop at 50', async () => {
  const h = load();
  const text = csv([['08:00:00:000', 0], ['08:00:01:000', 3000], ['08:00:01:000', 3100], ['08:00:02:000', 3200]]);
  await h.importFiles([{ name: 'first.csv', text: async () => text }]);
  const first = h.S.tests[0];
  assert.deepEqual(plain(first.points).map(p => [p.x, p.y]), [[0, 0], [1, 3000], [1, 3100], [2, 3200]]);
  first.comments = 'Keep this review';
  await h.importFiles([
    { name: 'first.csv', text: async () => { throw Error('Duplicate file must not be read'); } },
    ...Array.from({ length: 51 }, (_, i) => ({ name: `extra-${i}.csv`, text: async () => text }))
  ]);
  assert.equal(h.S.tests.length, 50);
  assert.equal(h.S.tests.filter(t => t.name === 'first.csv').length, 1);
  assert.equal(h.S.tests.find(t => t.name === 'first.csv'), first);
  assert.equal(first.comments, 'Keep this review');
  assert.match(h.get('csStatus').textContent, /50-file maximum/);
});

test('file-picker change imports every selection even after the input is cleared', async () => {
  const h = load(), input = h.get('csFiles');
  const files = Array.from({ length: 3 }, (_, i) => ({ name: `picker-${i}.csv`, text: async () => csv() }));
  input.files = files;
  // File inputs expose a live FileList that can be emptied by clearing value.
  Object.defineProperty(input, 'value', { set(value) { if (value === '') files.length = 0; } });
  input.emit('change');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.S.tests.length, 3);
  assert.match(h.get('csStatus').textContent, /3 Crosby recordings imported/);
});

async function run() {
  const results = [];
  for (const { name, body } of tests) {
    try { await body(); results.push({ name, passed: true, error: null }); }
    catch (error) { results.push({ name, passed: false, error: error.stack || String(error) }); }
  }
  return results;
}

module.exports = { run };
if (require.main === module) {
  run().then(results => {
    for (const result of results) if (!result.passed) console.error(`FAIL ${result.name}\n${result.error}\n`);
    console.log(`${results.filter(result => result.passed).length}/${results.length} Crosby regression checks passed`);
    if (results.some(result => !result.passed)) process.exitCode = 1;
  }).catch(error => { console.error(error); process.exitCode = 1; });
}
