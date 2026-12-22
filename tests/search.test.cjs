const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const cityScript = fs.readFileSync(path.join(__dirname, '../municipalities.js'), 'utf8');
const reviewScript = fs.readFileSync(path.join(__dirname, '../reviews.js'), 'utf8');

// Run the actual page and its event handlers without external services.
function page({ savedQuery = '', storageBlocked = false, cityDataUnavailable = false } = {}) {
  function element(attrs = {}) {
    const classes = new Set((attrs.class || '').split(' ').filter(Boolean));
    const node = {
      value: '', textContent: '', innerHTML: '', disabled: false,
      dataset: Object.fromEntries(Object.entries(attrs).filter(([k]) => k.startsWith('data-'))
        .map(([k, v]) => [k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()), v])),
      attrs: { ...attrs }, listeners: {},
      classList: {
        add: c => classes.add(c), remove: c => classes.delete(c),
        contains: c => classes.has(c),
        toggle(c, on) { if (on ?? !classes.has(c)) classes.add(c); else classes.delete(c); }
      },
      setAttribute(k, v) { this.attrs[k] = v; },
      addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); },
      fire(k, detail = {}) { for (const fn of this.listeners[k] || []) fn({ target: this, ...detail }); }
    };
    return node;
  }
  const markup = html.split('<script>')[0];
  const nodes = [...markup.matchAll(/<(?:input|button|select|div|main|section|datalist|p|details)[^>]*>/g)].map(match => {
    const attrs = Object.fromEntries([...match[0].matchAll(/([\w-]+)="([^"]*)"/g)]
      .map(([, k, v]) => [k, v]));
    return element(attrs);
  });
  const ids = Object.fromEntries(nodes.filter(n => n.attrs.id).map(n => [n.attrs.id, n]));
  const chips = nodes.filter(n => n.dataset.mode);
  const quick = nodes.filter(n => n.dataset.quick);
  const nearby = nodes.filter(n => n.dataset.nearby);
  const family = nodes.filter(n => n.dataset.familyKind);
  const opened = [], alerts = [], saved = new Map([['gourmet-last-query-v2', savedQuery]]);
  let locationRequest;
  const context = vm.createContext({
    document: {
      getElementById: id => ids[id],
      querySelectorAll: selector => ({ '.chip': chips, '.chip[data-mode]': chips, '[data-quick]': quick, '[data-nearby]': nearby, '[data-family-kind]': family }[selector] || [])
    },
    window: {
      location: { href: 'app' },
      open(url, target, features) {
        const win = { location: { href: url }, target, features, close() { this.closed = true; } };
        opened.push(win);
        return win;
      }
    },
    localStorage: {
      getItem(key) { if (storageBlocked) throw Error('blocked'); return saved.get(key) || null; },
      setItem(key, value) { if (storageBlocked) throw Error('blocked'); saved.set(key, value); }
    },
    navigator: { geolocation: { getCurrentPosition(ok, fail, options) { locationRequest = { ok, fail, options }; } } },
    alert: message => alerts.push(message),
    URL, setTimeout, clearTimeout
  });
  if (!cityDataUnavailable) vm.runInContext(cityScript, context);
  vm.runInContext(reviewScript, context);
  vm.runInContext(script, context);
  return {
    ids, opened, alerts, saved, context,
    run: expression => vm.runInContext(expression, context),
    query(value) { ids.q.value = value; ids.q.fire('input'); },
    pref(value) { ids.pref.value = value; ids.pref.fire('change'); },
    city(value) { ids.city.value = value; ids.city.fire('change'); },
    display(value) { ids.resultMode.value = value; ids.resultMode.fire('change'); },
    mode(value) { chips.find(n => n.dataset.mode === value).fire('click'); },
    familyKind(value) { family.find(n => n.dataset.familyKind === value).fire('click'); },
    kind(value) { ids.kind.value = value; ids.kind.fire('change'); },
    quick(value) { quick.find(n => n.dataset.quick === value).fire('click'); },
    nearby(value) { nearby.find(n => n.dataset.nearby === value).fire('click'); },
    geolocate() { locationRequest.ok({ coords: { latitude: 35.4, longitude: 136.7 } }); },
    locationFail() { locationRequest.fail({ code: 1 }); }
  };
}
function mapsText(url) {
  const parsed = new URL(url);
  return parsed.searchParams.get('query') || decodeURIComponent(parsed.pathname.split('/search/')[1].split('/')[0]);
}

test('every category searches the selected business type with the chosen region', async t => {
  const cases = {
    all: '飲食店', ramen: 'ラーメン店', tonkotsu: 'とんこつラーメン店', famous: '人気の飲食店',
    tourist: '郷土料理店 名物料理', roadstation: '道の駅',
    seafood: '海鮮料理店', udon: 'うどん店', meat: '肉料理店'
  };
  for (const [mode, term] of Object.entries(cases)) await t.test(mode, () => {
    const p = page();
    p.pref('山形');
    p.mode(mode);
    // "All" with a location and no dish must still search restaurants.
    assert.equal(mapsText(p.run('mapsSearchUrl()')), '山形県 ' + term);
    assert.equal(p.context.window.location.href, 'app');
  });
});

test('udon and meat searches do not combine alternative dishes', () => {
  const p = page();
  p.query('長野 麺 ラーメン うどん そば');
  p.mode('udon');
  assert.equal(mapsText(p.run('mapsSearchUrl()')), '長野 うどん店');
  p.mode('meat');
  p.kind('ステーキ店');
  assert.equal(mapsText(p.run('mapsSearchUrl()')), '長野 ステーキ店');
  assert.equal(p.context.window.location.href, 'app');
});


test('regional catalog lists every registered candidate in all 47 prefectures', () => {
  const p=page();p.mode('localchain');
  const chains=p.run('LOCAL_CHAINS');assert.equal(chains.length,101);
  const prefs=[...html.match(/<select id="pref"[\s\S]*?<\/select>/)[0].matchAll(/<option>([^<]+)<\/option>/g)].map(m=>m[1]);
  assert.equal(prefs.length,47);assert.equal(new Set(chains.map(c=>c.name)).size,chains.length);
  for(const c of chains){
    assert.ok(p.run('MODES.localchain.kinds').some(([,value])=>value==='ローカルチェーン '+c.kind));
    assert.ok(c.cuisines.length && c.cuisines.every(k=>['和食','洋食','中華'].includes(k)));
    assert.ok(c.prefs.every(pref=>prefs.includes(pref)));assert.equal(new URL(c.source).protocol,'https:');
  }
  for(const name of ['ガスト','ジョイフル','サイゼリヤ','マクドナルド']) assert.ok(!chains.some(c=>c.name===name));
  for(const pref of ['',...prefs]) {
    p.pref(pref);const count=chains.filter(c=>!pref||c.prefs.includes(pref)).length;
    assert.equal(p.run('chainCandidates().length'),count);
    assert.equal((p.ids.results.innerHTML.match(/class="card/g)||[]).length,count);
    assert.equal(p.ids.chain.disabled,count===0);
    if(!count) assert.ok(p.ids.results.innerHTML.includes('まだ登録されていません'));
  }
});

test('western family restaurants are discoverable by prefecture and cuisine with working search links', () => {
  const p = page();
  p.mode('localchain');
  const examples = [
    ['大阪', '大阪市 北区', '和食', '和食さと', '和食さと'],
    ['京都', '舞鶴市', '洋食', 'トマト＆オニオン', 'トマト＆オニオン'],
    ['鳥取', '倉吉市', '洋食', 'ミスター・バーク', 'ミスター・バーク'],
    ['島根', '松江市', '洋食', 'トマト＆オニオン', 'トマト＆オニオン'],
    ['愛媛', '松山市', '和食', 'レストラン北斗', '北斗 レストラン'],
    ['佐賀', '嬉野市', '洋食', 'ぎゅう丸', 'ぎゅう丸'],
    ['沖縄', '那覇市', '和食', '和風亭', '和風亭'],
    ['大阪', '藤井寺市', '洋食', 'ビッグジョー', 'ビッグジョー'],
    ['大阪', '柏原市', '洋食', 'レストランシャロン', 'レストラン シャロン'],
    ['和歌山', '和歌山市', '和食', '信濃路', '信濃路'],
    ['高知', '高知市', '和食', 'ゆうゆう', '和食レストラン ゆうゆう'],
    ['岡山', '倉敷市', '中華', '中華園', '中華園'],
    ['熊本', '熊本市 中央区', '中華', '紅蘭亭', '紅蘭亭'],
    ['京都', '京都市 左京区', '和食', 'かごの屋', 'かごの屋'],
    ['愛媛', '松山市', '中華', 'チャイナハウスすけろく', 'チャイナハウスすけろく'],
    ['山口', '周南市', '中華', '中国料理 敦煌', '中国料理 敦煌'],
    ['山口', '下関市', '和食', '庄屋', '和食レストラン 庄屋'],
    ['鹿児島', '鹿屋市', '和食', '庄屋', '和食レストラン 庄屋']
  ];
  for (const [pref, city, cuisine, brand, query] of examples) {
    p.pref(pref); p.city(city); p.familyKind(cuisine);
    p.ids.chain.value = ''; p.ids.chain.fire('change');
    assert.ok(p.ids.results.innerHTML.includes(brand.replaceAll('&', '&amp;')), brand);
    p.ids.chain.value = brand; p.ids.chain.fire('change');
    p.ids.searchBtn.fire('click');
    assert.equal(mapsText(p.context.window.location.href), p.run('fullPrefName(STATE.pref)') + ' ' + city + ' ' + query);
  }
  p.pref('沖縄'); p.familyKind('洋食');
  assert.ok(!p.ids.chain.innerHTML.includes('和風亭'));
  p.pref('大阪');
  assert.ok(!p.ids.chain.innerHTML.includes('トマト＆オニオン'), 'official Osaka location is temporarily closed');
  p.pref('香川'); p.familyKind('中華');
  assert.ok(!p.ids.chain.innerHTML.includes('チャイナハウスすけろく'), 'closed Kamifukuoka location is excluded');
  p.pref('広島'); p.familyKind('和食');
  assert.ok(!p.ids.chain.innerHTML.includes('庄屋'), 'no Shoya branch in the official Hiroshima listing');
});

test('dropdown and direct buttons stay synchronized and survive region and category reselection', () => {
  const p=page();p.mode('localchain');
  for(const k of ['和食','洋食','中華']) {
    p.familyKind(k);assert.equal(p.ids.kind.value,'ローカルチェーン '+k);
    assert.ok(p.run('chainCandidates().length')>0);
    assert.ok(p.run('chainCandidates()').every(c=>c.cuisines.includes(k)));
    p.mode('localchain');assert.equal(p.ids.kind.value,'ローカルチェーン '+k);
    p.pref('新潟');assert.equal(p.ids.kind.value,'ローカルチェーン '+k);
    assert.ok(p.ids.results.innerHTML.includes('レストラン三宝'));p.pref('');
  }
  p.kind('ローカルチェーン 和食');assert.equal(p.run('STATE.kind'),'ローカルチェーン 和食');
  p.familyKind('ファミリーレストラン');assert.equal(p.run('chainCandidates().length'),43);
  assert.ok(p.run('chainCandidates()').every(c=>c.kind==='ファミリーレストラン'));
  p.familyKind('飲食店');assert.equal(p.run('chainCandidates().length'),p.run('LOCAL_CHAINS.length'));
  p.mode('meat');assert.equal(p.ids.familyFilters.classList.contains('hidden'),true);
  p.kind('焼肉店');assert.equal(p.run('categoryTerm()'),'焼肉店');
});

test('changing cuisine invalidates an incompatible chain and does not navigate', () => {
  const p=page();p.pref('北海道');p.mode('localchain');p.ids.chain.value='とんでん';p.ids.chain.fire('change');
  p.familyKind('洋食');assert.equal(p.ids.chain.value,'');assert.ok(p.ids.chain.innerHTML.includes('ヴィクトリアステーション'));
  assert.ok(!p.ids.chain.innerHTML.includes('とんでん'));assert.equal(p.context.window.location.href,'app');
  p.pref('山梨');assert.equal(p.ids.chain.disabled,true);assert.equal(p.ids.kind.value,'ローカルチェーン 洋食');
});

test('family search uses the selected region and brand and ignores unrelated free text', () => {
  const p=page();p.pref('静岡');p.city('磐田市');p.query('ガスト サイゼリヤ');p.mode('localchain');
  p.ids.chain.value='炭焼きレストランさわやか';p.ids.chain.fire('change');
  assert.equal(p.run('searchText()'),'静岡県 磐田市 炭焼きレストランさわやか');
  p.ids.searchBtn.fire('click');assert.equal(mapsText(p.context.window.location.href),p.run('searchText()'));
});

test('missing family candidates never fall back to national chain or generic API searches', async () => {
  const p=page();p.pref('山梨');p.quick('localchain');p.familyKind('うどん');
  assert.equal(p.context.window.location.href,'app');assert.ok(!p.ids.results.innerHTML.includes('href='));
  p.display('reviews');p.ids.placesKey.value='test';const requests=connectMockPlaces(p,()=>({places:[]}));
  await p.run('searchStores()');assert.equal(requests.length,0);
});

test('family candidate links keep the selected city and escape names', () => {
  const p=page({savedQuery:'ガスト'});p.pref('埼玉');p.city('川口市');p.mode('localchain');
  const maps=[...p.ids.results.innerHTML.matchAll(/href="([^"]+)"/g)].map(m=>m[1].replaceAll('&amp;','&')).filter(u=>u.startsWith('https://www.google.com/maps/'));
  assert.equal(maps.length,p.run('chainCandidates().length'));assert.ok(maps.every(u=>mapsText(u).startsWith('埼玉県 川口市 ')&&!mapsText(u).includes('ガスト')));
  assert.ok(p.run('chainCard({...LOCAL_CHAINS[0],name:"A&B"})').includes('A&amp;B'));
  assert.ok(p.ids.chainNote.innerHTML.includes('支店・店舗数ではありません'));
});

test('family reviews keep matching names and aliases but reject national chains and other regions', async () => {
  const p=page();p.pref('北海道');p.mode('localchain');p.ids.chain.value='ヴィクトリアステーション';p.ids.chain.fire('change');p.display('reviews');p.ids.placesKey.value='test';
  connectMockPlaces(p,()=>({places:[
    store('a',10,{displayName:'ヴィクトリアステーション 札幌店',formattedAddress:'北海道札幌市'}),
    store('b',9,{displayName:'ビクトリアステーション 旭川店',formattedAddress:'北海道旭川市'}),
    store('c',999,{displayName:'ガスト 札幌店',formattedAddress:'北海道札幌市'}),
    store('d',100,{displayName:'ヴィクトリアステーション 東京店',formattedAddress:'東京都'})
  ]}));await p.run('searchStores()');
  assert.ok(p.ids.results.innerHTML.includes('札幌店'));assert.ok(p.ids.results.innerHTML.includes('旭川店'));
  assert.ok(!p.ids.results.innerHTML.includes('ガスト'));assert.ok(!p.ids.results.innerHTML.includes('東京店'));
});

test('regional brand aliases survive review filtering without mixing other brands', async () => {
  for (const [pref, brand, displayName] of [
    ['大阪', 'ビッグジョー', 'BIG JOE 藤井寺店'],
    ['大阪', 'レストランシャロン', 'シャロン 柏原店'],
    ['京都', 'かごの屋', 'かごのや 京都リサーチパーク店'],
    ['愛媛', 'チャイナハウスすけろく', 'すけろく 束本店'],
    ['山口', '中国料理 敦煌', '海鮮酒家 敦煌 下関店']
  ]) {
    const p=page(); p.pref(pref); p.mode('localchain');
    p.ids.chain.value=brand; p.ids.chain.fire('change'); p.display('reviews');
    connectMockPlaces(p,()=>({places:[
      store('matching', 10, {displayName, formattedAddress:p.run('fullPrefName(STATE.pref)')}),
      store('other', 999, {displayName:'ガスト', formattedAddress:p.run('fullPrefName(STATE.pref)')})
    ]}));
    await p.run('searchStores()');
    assert.ok(p.ids.results.innerHTML.includes(displayName), brand);
    assert.ok(!p.ids.results.innerHTML.includes('ガスト'), brand);
  }
});

test('specialty filters preserve region and invalidate incompatible brand selections', () => {
  const p=page();p.mode('localchain');
  for(const kind of ['うどん','ラーメン','定食・食堂','ステーキ・ハンバーグ','中華料理','お好み焼き','鶏料理']) {
    p.pref('');p.familyKind(kind);
    const candidates=p.run('chainCandidates()');
    assert.ok(candidates.length>0);
    assert.ok(candidates.every(c=>c.kind===kind));
    assert.equal(p.ids.kind.value,'ローカルチェーン '+kind);
  }
  p.pref('福岡');p.familyKind('うどん');p.ids.chain.value='牧のうどん';p.ids.chain.fire('change');
  p.familyKind('ラーメン');assert.equal(p.ids.chain.value,'');
  assert.ok(p.ids.chain.innerHTML.includes('大砲ラーメン'));
  assert.ok(!p.ids.chain.innerHTML.includes('牧のうどん'));
  p.pref('奈良');assert.ok(!p.ids.chain.innerHTML.includes('大砲ラーメン'));
  assert.ok(p.ids.chain.innerHTML.includes('彩華ラーメン'));
  p.familyKind('ファミリーレストラン');assert.ok(!p.ids.chain.innerHTML.includes('彩華ラーメン'));
  p.pref('山梨');assert.ok(p.ids.chain.innerHTML.includes('五味八珍'));
});

test('new specialists generate region and brand queries without conflicting cuisine text', () => {
  const examples=[
    ["福岡","うどん","小麦冶","小麦冶"],
    ["香川","うどん","こだわり麺や","こだわり麺や"],
    ["香川","うどん","めりけんや","めりけんや"],
    ["愛知","うどん","どんどん庵","どんどん庵"],
    ["愛知","うどん","若鯱家","若鯱家"],
    ["香川","うどん","さぬき麺業","さぬき麺業"],
    ["大阪","ラーメン","河童ラーメン本舗","河童ラーメン本舗"],
    ["兵庫","ラーメン","もっこす","中華そば もっこす"],
    ["兵庫","ラーメン","希望軒","希望軒"],
    ["大阪","ラーメン","九州らーめん亀王","九州らーめん亀王"],
    ["福岡","ラーメン","暖暮","ラーメン 暖暮"],
    ["福岡","ラーメン","龍の家","ラーメン 龍の家"],
    ["熊本","ラーメン","黒亭","熊本ラーメン 黒亭"],
    ["熊本","ラーメン","桂花ラーメン","桂花ラーメン"],
    ["大分","うどん","鳴門うどん","鳴門うどん"],
    ["香川","うどん","たも屋","たも屋"],
    ["岐阜","ラーメン","岐阜タンメン","岐阜タンメン"],
    ["愛知","ラーメン","藤一番","ラーメン 藤一番"],
    ["東京","中華料理","福しん","手もみラーメン 福しん"],
    ["鳥取","寿司","回転すし北海道","回転すし北海道"],
    ["広島","寿司","すし辰","すし辰"],
    ["岡山","寿司","すし遊館","すし遊館"],
    ["広島","寿司","すし丸","回転寿司 すし丸"],
    ["高知","寿司","寿し一貫","寿し一貫"],
    ["広島","お好み焼き","お好み焼き徳川","お好み焼き 徳川"],
    ["広島","お好み焼き","ちんちくりん","お好み焼き ちんちくりん"],
    ["広島","お好み焼き","電光石火","お好み焼き 電光石火"],
    ["兵庫","お好み焼き","お好み焼き偶","お好み焼き 偶"],
    ["大阪","とんかつ","かつアンドかつ","かつアンドかつ"],
    ["熊本","とんかつ","勝烈亭","勝烈亭"],
    ["大阪","うどん","こがらや","うどん こがらや"],
    ["福岡","ラーメン","麺や兼虎","麺や兼虎"],
    ["石川","カレー","カレーのチャンピオン","カレーのチャンピオン"],
    ["大阪","カレー","インデアンカレー","インデアンカレー"],
    ["福岡","うどん","因幡うどん","因幡うどん"],
    ["福岡","うどん","人力うどん","人力うどん"],
    ["福岡","ラーメン","博多めんちゃんこ亭","博多めんちゃんこ亭"],
    ["福岡","ラーメン","大龍ラーメン","大龍ラーメン"],
    ["高知","とんかつ","かつ処季の屋","かつ処季の屋"],
    ["福岡","ラーメン","ふくの家","久留米ラーメン ふくの家"],
    ['福岡','うどん','牧のうどん','牧のうどん'],
    ['東京','うどん','大地のうどん','大地のうどん'],
    ['島根','うどん','どんどん','うどん どんどん'],
    ['大阪','うどん','讃岐製麺','讃岐製麺'],
    ['沖縄','ラーメン','天理スタミナラーメン','天理スタミナラーメン'],
    ['佐賀','ラーメン','大砲ラーメン','大砲ラーメン'],
    ['徳島','ラーメン','ラーメン東大','ラーメン東大'],
    ['和歌山','ラーメン','ラーメン横綱','ラーメン横綱'],
    ['長野','ラーメン','テンホウ','テンホウ'],
    ['兵庫','定食・食堂','街かど屋','街かど屋'],
    ['岡山','定食・食堂','ザめしや','ザめしや'],
    ['高知','定食・食堂','一汁三菜食堂','一汁三菜食堂'],
    ['香川','鶏料理','骨付鳥 一鶴','骨付鳥 一鶴'],
    ['長崎','お好み焼き','どんどん亭','どんどん亭'],
    ['大阪','中華料理','ぎょうざの満洲','ぎょうざの満洲'],
    ['新潟','ステーキ・ハンバーグ','ステーキのさる～ん','ステーキのさる～ん'],
    ['石川','ステーキ・ハンバーグ','石焼ステーキ贅','石焼ステーキ贅'],
    ['岡山','ファミリーレストラン','ステーキのあさくま','ステーキのあさくま']
  ];
  for(const [pref,kind,brand,query] of examples) {
    const p=page({savedQuery:'ガスト ラーメン'});p.pref(pref);p.mode('localchain');p.familyKind(kind);
    assert.ok(p.ids.chain.innerHTML.includes(brand),brand);
    p.ids.chain.value=brand;p.ids.chain.fire('change');p.ids.searchBtn.fire('click');
    assert.equal(mapsText(p.context.window.location.href),p.run('fullPrefName(STATE.pref)')+' '+query);
  }
});

test('specialist review aliases exclude similar brand names and other prefectures', async () => {
  for(const [pref,brand,accepted,rejected] of [
    ['山口','どんどん','どんどん 湯田店','どんどん亭 宇部店'],
    ['山口','どんどん','どんどん 湯田店','どんどん庵'],
    ['鳥取','回転すし北海道','回転すし北海道 湖山店','北海道食堂'],
    ['石川','カレーのチャンピオン','チャンピオンカレー 県庁前店','カレー食堂'],
    ['愛知','ステーキのあさくま','あさくま 桜山店','カレーのあさくま'],
    ['奈良','彩華ラーメン','サイカラーメン 本店','ガスト'],
    ['新潟','ステーキのさる～ん','さるーん 新発田店','ガスト']
  ]) {
    const p=page();p.pref(pref);p.mode('localchain');p.ids.chain.value=brand;p.ids.chain.fire('change');p.display('reviews');
    connectMockPlaces(p,()=>({places:[
      store('yes',10,{displayName:accepted,formattedAddress:p.run('fullPrefName(STATE.pref)')}),
      store('no',1000,{displayName:rejected,formattedAddress:p.run('fullPrefName(STATE.pref)')}),
      store('other-region',100,{displayName:accepted+' 他県店',formattedAddress:'北海道'})
    ]}));
    await p.run('searchStores()');
    assert.ok(p.ids.results.innerHTML.includes(accepted),brand);
    assert.ok(!p.ids.results.innerHTML.includes(rejected),brand);
    assert.ok(!p.ids.results.innerHTML.includes('他県店'),brand);
  }
});

test('family review search displays all twenty matching branches', async () => {
  const p=page();p.pref('埼玉');p.mode('localchain');p.ids.chain.value='とんでん';p.ids.chain.fire('change');p.display('reviews');p.ids.placesKey.value='test';
  connectMockPlaces(p,()=>({places:Array.from({length:20},(_,i)=>store('branch'+i,i+1,{displayName:'とんでん 支店'+i,formattedAddress:'埼玉県川口市'}))}));
  await p.run('searchStores()');assert.ok(p.ids.status.textContent.includes('20店表示'));assert.ok(p.ids.results.innerHTML.includes('とんでん 支店0'));
});

test('all selectable dish types keep the area and replace conflicting cuisine', async t => {
  const cases = {
    seafood: ['海鮮料理店', '海鮮丼専門店', '寿司店'],
    meat: ['肉料理店', '焼肉店', 'ステーキ店', '焼鳥店', 'とんかつ店', 'ハンバーグ専門店']
  };
  for (const [mode, kinds] of Object.entries(cases)) for (const kind of kinds) await t.test(kind, () => {
    const p = page();
    p.query('高山 飛騨牛 ラーメン カフェ 人気 グルメ');
    p.mode(mode);
    p.kind(kind);
    assert.equal(mapsText(p.run('mapsSearchUrl()')), '高山 ' + kind);
    assert.equal(new URL(p.run('webSearchUrl()')).searchParams.get('q'), '高山 ' + kind);
  });
});

test('udon and tonkotsu stay independent from ramen across maps, web, reviews and nearby search', async () => {
  const p = page();
  p.pref('福岡'); p.city('福岡市 博多区');
  p.query('ラーメン うどん 豚骨ラーメン とんこつラーメン');
  p.mode('tonkotsu');
  assert.equal(p.run('searchText()'), '福岡県 福岡市 博多区 とんこつラーメン店');
  assert.equal(new URL(p.run('webSearchUrl()')).searchParams.get('q'), p.run('searchText()'));
  const requests = connectMockPlaces(p, () => ({places:[]}));
  p.display('reviews'); await p.run('searchStores()');
  assert.equal(requests[0].includedType, 'ramen_restaurant');
  assert.equal(requests[0].textQuery, '福岡県 福岡市 博多区 とんこつラーメン店');
  p.mode('ramen');
  assert.equal(p.run('searchText()'), '福岡県 福岡市 博多区 ラーメン店');
  p.mode('udon');
  assert.equal(p.run('searchText()'), '福岡県 福岡市 博多区 うどん店');
  assert.equal(p.ids.kind.value, '');
  p.display('maps'); p.ids.locBtn.fire('click'); p.geolocate();
  p.nearby('tonkotsu');
  assert.equal(mapsText(p.opened.at(-1).location.href), 'とんこつラーメン店');
  p.nearby('udon');
  assert.equal(mapsText(p.opened.at(-1).location.href), 'うどん店');
});

test('ramen replaces unrelated whole keywords but keeps shop names and extra requirements', () => {
  const p = page();
  p.query('山形市・焼肉、人気，グルメ おすすめ');
  p.mode('ramen');
  assert.equal(p.run('searchText()'), '山形市 ラーメン店');
  p.query('岐南 九州ラーメンうまか 味噌 濃厚');
  assert.equal(p.run('searchText()'), '岐南 九州ラーメンうまか 味噌 濃厚 ラーメン店');
  assert.ok(p.ids.results.innerHTML.includes(encodeURIComponent('岐南 九州ラーメンうまか 味噌 濃厚 ラーメン店')));
});

test('a single compatible input dish selects its specific subtype', () => {
  const p = page();
  p.query('名古屋 焼き鳥');
  p.mode('meat');
  assert.equal(p.ids.kind.value, '焼鳥店');
  assert.equal(p.run('searchText()'), '名古屋 焼鳥店');
});

test('quick search replaces the previous category and keeps typed location', () => {
  const p = page();
  p.query('山形市 ラーメン');
  p.mode('ramen');
  p.quick('roadstation');
  assert.equal(mapsText(p.context.window.location.href), '山形市 ラーメン 道の駅');
  p.quick('roadstation');
  assert.equal(mapsText(p.context.window.location.href), '山形市 ラーメン 道の駅');
  assert.equal(p.ids.q.value, '山形市 ラーメン');
  p.pref('千葉');
  p.query('人気グルメ・千葉');
  p.mode('famous');
  p.ids.searchBtn.fire('click');
  assert.equal(mapsText(p.context.window.location.href), '千葉県 人気の飲食店');
});

test('all prefectures use unambiguous suffixes and do not duplicate the selected prefecture', () => {
  const p = page();
  for (const [pref, full] of [['東京', '東京都'], ['京都', '京都府'], ['大阪', '大阪府'], ['岐阜', '岐阜県'], ['北海道', '北海道']]) {
    p.query(pref + ' ラーメン');
    p.pref(pref);
    p.mode('ramen');
    assert.equal(p.run('searchText()'), full + ' ラーメン店');
  }
});

test('famous searches keep an explicitly requested cuisine', () => {
  const p = page();
  p.query('山形市 ラーメン 人気 グルメ');
  p.mode('famous');
  p.ids.searchBtn.fire('click');
  assert.equal(mapsText(p.context.window.location.href), '山形市 ラーメン 人気店');
});

test('editing the input immediately refreshes every search link without navigation', () => {
  const p = page();
  p.mode('ramen');
  p.query('山形市 焼肉');
  assert.ok(p.ids.results.innerHTML.includes(encodeURIComponent('山形市 ラーメン店')));
  assert.ok(!p.ids.results.innerHTML.includes('道の駅を検索'));
  assert.equal(p.context.window.location.href, 'app');
});

test('free-text searches and saved queries retain their original cuisine', () => {
  const p = page({ savedQuery: '白川郷 食べ歩き' });
  assert.equal(p.ids.q.value, '白川郷 食べ歩き');
  p.query('高山 飛騨牛');
  assert.equal(p.run('searchText()'), '高山 飛騨牛');
  assert.equal(p.saved.get('gourmet-last-query-v2'), '高山 飛騨牛');
  p.query('');
  assert.equal(p.run('searchText()'), '飲食店');
});

test('geolocation retains the selected dish and clears the previous location', () => {
  const p = page();
  p.query('遠い町 ステーキ');
  p.pref('山形');
  p.mode('meat');
  p.ids.locBtn.fire('click');
  assert.equal(p.ids.locBtn.disabled, true);
  p.geolocate();
  assert.equal(p.ids.locBtn.disabled, false);
  assert.equal(p.ids.pref.value, '');
  assert.equal(p.ids.q.value, '');
  assert.equal(p.opened.length, 0);
  assert.equal(p.ids.nearbyPanel.classList.contains('hidden'), false);
  p.ids.nearbyCurrent.fire('click');
  assert.equal(mapsText(p.opened[0].location.href), 'ステーキ店');
  assert.ok(p.opened[0].location.href.includes('@35.4,136.7,14z'));
  p.nearby('ramen');
  assert.equal(mapsText(p.opened.at(-1).location.href), 'ラーメン店');
  assert.equal(p.run('STATE.mode'), 'ramen');
  assert.ok(new URL(p.run('webSearchUrl()')).searchParams.get('q').includes('35.4,136.7 周辺'));
  p.pref('愛知');
  assert.equal(p.run('STATE.coords'), null);
  assert.equal(mapsText(p.run('mapsSearchUrl()')), '愛知県 ラーメン店');
});

test('location cancellation and location errors restore controls', () => {
  const p = page();
  p.mode('ramen');
  p.ids.locBtn.fire('click');
  p.locationFail();
  assert.equal(p.ids.locBtn.disabled, false);
  assert.equal(p.ids.pref.disabled, false);
  assert.equal(p.opened.length, 0);
  assert.equal(p.run('STATE.coords'), null);
  assert.equal(p.alerts.length, 1);
  p.ids.locBtn.fire('click');
  p.geolocate();
  p.ids.locBtn.fire('click');
  assert.equal(p.run('STATE.coords'), null);
  assert.equal(p.ids.nearbyPanel.classList.contains('hidden'), true);
});

test('Enter searches but IME composition does not trigger navigation', () => {
  const p = page();
  p.query('山形市');
  p.mode('ramen');
  let prevented = 0;
  p.ids.q.fire('keydown', { key: 'Enter', isComposing: true, preventDefault() { prevented++; } });
  p.ids.q.fire('keydown', { key: 'Enter', keyCode: 229, preventDefault() { prevented++; } });
  assert.equal(p.context.window.location.href, 'app');
  p.ids.q.fire('keydown', { key: 'Enter', preventDefault() { prevented++; } });
  assert.equal(prevented, 1);
  assert.equal(mapsText(p.context.window.location.href), '山形市 ラーメン店');
});

test('storage restrictions do not prevent searching and input is escaped', () => {
  const p = page({ storageBlocked: true });
  p.query('<img src=x onerror=alert(1)>');
  p.mode('ramen');
  assert.ok(p.ids.results.innerHTML.includes('&lt;img'));
  assert.ok(!p.ids.results.innerHTML.includes('<img'));
  p.ids.searchBtn.fire('click');
  assert.ok(mapsText(p.context.window.location.href).endsWith('ラーメン店'));
});

test('city suggestions cover every prefecture and include towns, villages and city wards', () => {
  const p = page();
  assert.equal(p.run('Object.keys(CITY_DATA).length'), 47);
  p.pref('山形');
  assert.ok(p.ids.city.innerHTML.includes('山形市'));
  assert.ok(p.ids.city.innerHTML.includes('大石田町'));
  assert.ok(p.ids.city.innerHTML.includes('鮭川村'));
  p.pref('愛知');
  assert.ok(p.ids.city.innerHTML.includes('名古屋市 中区'));
  assert.ok(!p.ids.city.innerHTML.includes('山形市'));
  p.pref('東京');
  assert.ok(p.ids.city.innerHTML.includes('千代田区'));
});

test('city and category are used in main, quick and web searches', () => {
  const p = page();
  p.pref('山形');
  p.city('山形市');
  p.mode('ramen');
  assert.equal(p.run('searchText()'), '山形県 山形市 ラーメン店');
  assert.equal(new URL(p.run('webSearchUrl()')).searchParams.get('q'), '山形県 山形市 ラーメン店');
  p.quick('roadstation');
  assert.equal(mapsText(p.context.window.location.href), '山形県 山形市 道の駅');
});

test('prefecture changes remove the old city and never navigate automatically', () => {
  const p = page();
  p.pref('山形');
  p.city('山形市');
  p.mode('ramen');
  p.pref('岐阜');
  assert.equal(p.ids.city.value, '');
  assert.equal(p.run('searchText()'), '岐阜県 ラーメン店');
  assert.equal(p.context.window.location.href, 'app');
});

test('city entry normalizes spaces and avoids duplicate prefecture, city and ward names', () => {
  const p = page();
  p.pref('愛知');
  p.city('名古屋市 中区');
  p.query('名古屋市 中区 ステーキ');
  p.mode('meat');
  assert.equal(p.run('searchText()'), '愛知県 名古屋市 中区 ステーキ店');
  assert.ok(p.ids.resultTitle.textContent.includes('名古屋市 中区'));
});

test('missing municipality data disables the dropdown and explains free-text fallback', () => {
  const p = page({ cityDataUnavailable: true });
  p.pref('岐阜');
  assert.equal(p.ids.city.disabled, true);
  assert.ok(p.ids.cityNote.textContent.includes('読み込めません'));
  p.query('岐阜市');
  p.mode('ramen');
  assert.equal(p.run('searchText()'), '岐阜県 岐阜市 ラーメン店');
});

test('dropdown requires a prefecture, offers all cities and rejects a mismatched city', () => {
  const p = page();
  assert.match(html, /<select id="city"/);
  assert.equal(p.ids.city.disabled, true);
  p.city('山形市');
  assert.equal(p.run('searchText()'), '飲食店');
  p.pref('岐阜');
  assert.equal(p.ids.city.disabled, false);
  assert.ok(p.ids.city.innerHTML.includes('市区町村すべて'));
  p.city('山形市');
  assert.equal(p.run('searchText()'), '岐阜県 飲食店');
  p.city('岐阜市');
  p.city('');
  assert.equal(p.run('searchText()'), '岐阜県 飲食店');
  p.pref('');
  assert.equal(p.ids.city.disabled, true);
});

test('city selection and current-location search are mutually exclusive', () => {
  const p = page();
  p.pref('山形');
  p.city('山形市');
  p.mode('ramen');
  p.ids.locBtn.fire('click');
  assert.equal(p.ids.city.disabled, true);
  p.geolocate();
  assert.equal(p.ids.city.value, '');
  assert.equal(p.ids.city.disabled, true);
  assert.equal(p.opened.length, 0);
  p.ids.nearbyCurrent.fire('click');
  assert.equal(mapsText(p.opened[0].location.href), 'ラーメン店');
  p.pref('岐阜');
  p.city('岐阜市');
  assert.equal(p.run('STATE.coords'), null);
  assert.equal(mapsText(p.run('mapsSearchUrl()')), '岐阜県 岐阜市 ラーメン店');
});

test('location errors restore the appropriate dropdown state and selection', () => {
  for (const pref of ['', '山形']) {
    const p = page();
    p.pref(pref);
    if (pref) p.city('山形市');
    p.ids.locBtn.fire('click');
    p.locationFail();
    assert.equal(p.ids.city.disabled, !pref);
    assert.equal(p.ids.city.value, pref ? '山形市' : '');
  }
});

test('selecting a city or pressing Enter on the dropdown does not navigate', () => {
  const p = page();
  p.pref('岐阜');
  p.city('岐阜市');
  p.mode('ramen');
  p.ids.city.fire('keydown', {key:'Enter', preventDefault() {}});
  assert.equal(p.context.window.location.href, 'app');
  p.ids.searchBtn.fire('click');
  assert.equal(mapsText(p.context.window.location.href), '岐阜県 岐阜市 ラーメン店');
});

test('hamburg steak searches do not require the hamburger restaurant type', () => {
  const p = page();
  const options = {text:'ハンバーグ専門店', term:'ハンバーグ専門店', mode:'meat'};
  const api = p.context.window.GourmetReviews;
  assert.equal(api.request(options).includedType, 'restaurant');
  const candidates = [{id:'steak', displayName:'ハンバーグ店', types:['restaurant'], userRatingCount:20}];
  assert.equal(api.rank(candidates, options).length, 1);
});

test('generic cuisine variants and slash lists do not leak across category changes', () => {
  const p=page();p.pref('福岡');
  for(const mode of ['ramen','tonkotsu','udon','seafood','meat']) {
    p.query('博多駅 カレー店 うどん/ラーメン 道の駅');p.mode(mode);
    assert.equal(p.run('searchText()'),'福岡県 博多駅 '+p.run('categoryTerm()'));
  }
  p.query('カレー屋まるこ');p.mode('udon');
  assert.equal(p.run('searchText()'),'福岡県 カレー屋まるこ うどん店');
});

test('selected region takes priority over leftover explicit prefecture and municipality names', () => {
  const p=page();p.query('東京都 新宿区 濃厚');p.pref('大阪');p.city('大阪市 北区');p.mode('ramen');
  assert.equal(p.run('searchText()'),'大阪府 大阪市 北区 濃厚 ラーメン店');
  p.query('堺市 大阪市 北区 大阪王将');
  assert.equal(p.run('searchText()'),'大阪府 大阪市 北区 大阪王将 ラーメン店');
  p.city('');p.query('堺市');assert.equal(p.run('searchText()'),'大阪府 堺市 ラーメン店');
  p.pref('');p.query('東京都 新宿区');assert.equal(p.run('searchText()'),'東京都 新宿区 ラーメン店');
});

test('tourist searches target regional specialties and reject ordinary diners even with more reviews', async () => {
  const p=page();p.pref('岐阜');p.city('高山市');p.mode('tourist');
  assert.equal(p.run('searchText()'),'岐阜県 高山市 郷土料理店 名物料理');
  assert.equal(new URL(p.run('webSearchUrl()')).searchParams.get('q'),p.run('searchText()'));
  p.display('reviews');
  connectMockPlaces(p,()=>({places:[
    store('ordinary',9999,{displayName:'駅前食堂',formattedAddress:'岐阜県高山市',types:['restaurant']}),
    store('local',50,{displayName:'郷土料理 まるこ',formattedAddress:'岐阜県高山市',types:['restaurant']}),
    store('souvenir',500,{displayName:'名物 お土産売場',formattedAddress:'岐阜県高山市',types:['store']}),
    store('wrong-region',200,{displayName:'名物料理 まるこ',formattedAddress:'東京都',types:['restaurant']})
  ]}));
  await p.run('searchStores()');
  assert.ok(p.ids.results.innerHTML.includes('郷土料理 まるこ'));
  for(const name of ['駅前食堂','お土産売場','名物料理 まるこ']) assert.ok(!p.ids.results.innerHTML.includes(name));
  assert.ok(p.ids.results.innerHTML.includes('店名に郷土'));
});

test('free text and famous cuisine searches also request the exact supported restaurant type', async () => {
  for(const mode of ['all','famous','tourist']) {
    const p=page();p.query('博多駅 焼肉');p.mode(mode);p.display('reviews');
    const requests=connectMockPlaces(p,()=>({places:[]}));
    await p.run('searchStores()');assert.equal(requests[0].includedType,'yakiniku_restaurant');
  }
});

test('specialties reject high-review unrelated restaurants instead of accepting their broad type', () => {
  const api=page().context.window.GourmetReviews;
  for(const [term,name] of [
    ['うどん店','手打ちうどん まるこ'],['とんこつラーメン店','博多豚骨ラーメン'],
    ['つけ麺店','つけめん まるこ'],['海鮮丼専門店','海鮮丼 まるこ'],
    ['ハンバーグ専門店','ハンバーグ まるこ'],['パフェ専門店','パフェ まるこ'],
    ['肉料理店','炭火焼肉 まるこ']
  ]) {
    const types=['restaurant','ramen_restaurant','seafood_restaurant'];
    const result=api.rank([
      store('other',9000,{displayName:'一般食堂',types}),
      store('right',10,{displayName:name,types})
    ],{mode:'all',term});
    assert.deepEqual(Array.from(result,p=>p.id),['right'],term);
  }
  assert.equal(api.rank([store('burger',100,{displayName:'Hamburger',types:['restaurant']})],
    {term:'ハンバーグ専門店'}).length,0);
});

test('udon brand evidence uses the reviewed regional catalog without accepting ambiguous names', async () => {
  const p=page();p.pref('大阪');p.mode('udon');p.display('reviews');
  connectMockPlaces(p,()=>({places:[
    store('udon',10,{displayName:'讃岐製麺 大阪店',formattedAddress:'大阪府大阪市',types:['restaurant']}),
    store('wrong',999,{displayName:'どんどん亭',formattedAddress:'大阪府大阪市',types:['restaurant']})
  ]}));
  await p.run('searchStores()');
  assert.ok(p.ids.results.innerHTML.includes('讃岐製麺 大阪店'));
  assert.ok(!p.ids.results.innerHTML.includes('どんどん亭'));
});

function store(id, reviews, extra = {}) {
  return {
    id, displayName: 'ラーメン' + id, formattedAddress: '日本、山形県山形市',
    types: ['ramen_restaurant', 'restaurant'], primaryType: 'ramen_restaurant',
    rating: 4, userRatingCount: reviews, businessStatus: 'OPERATIONAL', ...extra
  };
}
function connectMockPlaces(p, getResult) {
  const requests = [];
  p.context.window.google = { maps: { async importLibrary(name) {
    assert.equal(name, 'places');
    return { Place: { async searchByText(request) {
      requests.push(request);
      return getResult(request);
    } } };
  } } };
  p.ids.placesKey.value = 'mock-key-for-tests-only';
  return requests;
}

test('review ranking uses actual counts before stars, excludes other cities and categories, and removes duplicate IDs', () => {
  const p = page();
  const places = [
    store('high-star', 20, {rating:5}), store('popular', 1500, {rating:3.5}),
    store('other-city', 9999, {formattedAddress:'山形県天童市'}),
    store('other-pref', 9999, {formattedAddress:'岐阜県山形市'}),
    store('wrong-type', 9999, {types:['hair_salon'], primaryType:'hair_salon'}),
    store('popular', 1500), store('closed', 9999, {businessStatus:'CLOSED_PERMANENTLY'}),
    store('future', 9999, {businessStatus:'FUTURE_OPENING'}), store('unknown', undefined)
  ];
  const ranked = p.context.window.GourmetReviews.rank(places, {
    text:'山形県 山形市 ラーメン店', pref:'山形県', city:'山形市', mode:'ramen', term:'ラーメン店'
  });
  assert.deepEqual(Array.from(ranked, s => s.id), ['popular', 'high-star', 'unknown']);
  assert.equal(places.length, 9);
});

test('equal review counts use rating to break ties and unknown counts remain after zero', () => {
  const p = page();
  const ranked = p.context.window.GourmetReviews.rank([
    store('unknown', null), store('low', 300, {rating:3}),
    store('high', 300, {rating:4.5}), store('zero', 0)
  ], {text:'ラーメン店', mode:'ramen', term:'ラーメン店'});
  assert.deepEqual(Array.from(ranked, s => s.id), ['high','low','zero','unknown']);
});

test('review search sends one request and displays the ten largest counts among retrieved candidates', async () => {
  const p = page();
  const requests = connectMockPlaces(p, () => ({places:Array.from({length:20}, (_, i) => store('店'+i, i*100))}));
  p.pref('山形'); p.city('山形市'); p.mode('ramen'); p.display('reviews');
  await p.run('searchStores()');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].textQuery, '山形県 山形市 ラーメン店');
  assert.equal(requests[0].maxResultCount, 20);
  assert.equal(requests[0].includedType, 'ramen_restaurant');
  assert.equal(requests[0].useStrictTypeFiltering, true);
  assert.ok(requests[0].fields.includes('userRatingCount'));
  const rendered = p.ids.results.innerHTML;
  assert.equal((rendered.match(/<article/g) || []).length, 10);
  assert.ok(rendered.indexOf('ラーメン店19') < rendered.indexOf('ラーメン店18'));
  assert.ok(rendered.includes('1,900件'));
  assert.ok(!rendered.includes('ラーメン店9<'));
  assert.ok(rendered.includes('地域全店を網羅するランキングではありません'));
  assert.ok(rendered.includes('Google Maps'));
  assert.equal(p.context.window.location.href, 'app');
  assert.deepEqual(Array.from(p.saved.keys()), ['gourmet-last-query-v2']);
});

test('missing API key never loads Google or substitutes a purported review-sorted map search', async () => {
  const p = page();
  p.display('reviews');
  await p.run('searchStores()');
  assert.equal(p.context.window.google, undefined);
  assert.equal(p.ids.reviewSettings.open, true);
  assert.ok(p.ids.results.innerHTML.includes('APIキーが必要'));
  assert.equal(p.context.window.location.href, 'app');
  assert.equal(p.opened.length, 0);
});

test('ordinary free searches do not call Places even if a key is present', async () => {
  const p = page();
  const requests = connectMockPlaces(p, () => ({places:[]}));
  p.pref('山形'); p.city('山形市'); p.mode('ramen');
  await p.run('searchStores()');
  assert.equal(requests.length, 0);
  assert.equal(mapsText(p.context.window.location.href), '山形県 山形市 ラーメン店');
});

test('review errors give a clear fallback and never reveal provider errors or keys', async () => {
  const p = page();
  connectMockPlaces(p, () => {throw Error('PRIVATE_KEY_OR_PROVIDER_ERROR');});
  p.display('reviews');
  await p.run('searchStores()');
  assert.ok(p.ids.results.innerHTML.includes('取得できませんでした'));
  assert.ok(p.ids.results.innerHTML.includes('口コミ件数順の指定なし'));
  assert.ok(!p.ids.results.innerHTML.includes('PRIVATE_KEY'));
  assert.ok(!p.ids.results.innerHTML.includes('mock-key-for-tests-only'));
  assert.equal(p.context.window.location.href, 'app');
});

test('changing the city while awaiting a search discards the old result', async () => {
  const p = page();
  let respond;
  const delayed = new Promise(resolve => { respond = resolve; });
  connectMockPlaces(p, () => delayed);
  p.pref('山形'); p.city('山形市'); p.mode('ramen'); p.display('reviews');
  const pending = p.run('searchStores()');
  p.pref('岐阜'); p.city('岐阜市');
  respond({places:[store('OLD-RESULT', 999)]});
  await pending;
  assert.ok(!p.ids.results.innerHTML.includes('OLD-RESULT'));
  assert.ok(p.ids.results.innerHTML.includes('岐阜市'));
});

test('nearby review candidates must be within ten kilometres and have known coordinates', () => {
  const p = page();
  const ranked = p.context.window.GourmetReviews.rank([
    store('near', 100, {location:{lat:35.4, lng:136.7}}),
    store('far', 10000, {location:{lat:36.4, lng:136.7}}),
    store('missing', 20000)
  ], {text:'ラーメン店', mode:'ramen', term:'ラーメン店', coords:{lat:35.4, lng:136.7}});
  assert.deepEqual(Array.from(ranked, s => s.id), ['near']);
});

test('shop names and data-provider labels are escaped; unsafe attribution links are excluded', async () => {
  const p = page();
  connectMockPlaces(p, () => ({places:[store('safe', undefined, {
    displayName:'<img onerror=alert(1)>',
    attributions:[
      {provider:'Good provider', providerURI:'https://example.com/source'},
      {provider:'<unsafe>', providerURI:'javascript:alert(1)'}
    ]
  })]}));
  p.mode('ramen'); p.display('reviews');
  await p.run('searchStores()');
  assert.ok(p.ids.results.innerHTML.includes('&lt;img'));
  assert.ok(p.ids.results.innerHTML.includes('件数不明'));
  assert.ok(p.ids.results.innerHTML.includes('https://example.com/source'));
  assert.ok(!p.ids.results.innerHTML.includes('javascript:'));
  assert.ok(!p.ids.results.innerHTML.includes('<unsafe>'));
});

test('first API search loads the SDK once, and changing a loaded key requires a reload', async () => {
  const p = page(), scripts = [], requests = [];
  p.context.document.createElement = tag => ({tagName:tag, remove() {this.removed = true;}});
  p.context.document.head = { appendChild(script) {
    scripts.push(script);
    p.context.window.google = {maps:{async importLibrary() {
      return {Place:{async searchByText(request) {requests.push(request); return {places:[]};}}};
    }}};
    queueMicrotask(() => p.context.window.initGourmetPlaces());
  }};
  p.ids.placesKey.value = 'first-mock-key';
  p.display('reviews');
  await p.run('searchStores()');
  await p.run('searchStores()');
  assert.equal(scripts.length, 1);
  assert.equal(new URL(scripts[0].src).searchParams.get('key'), 'first-mock-key');
  assert.equal(requests.length, 2);
  p.ids.placesKey.value = 'second-mock-key';
  await p.run('searchStores()');
  assert.equal(requests.length, 2);
  assert.ok(p.ids.results.innerHTML.includes('ページを再読み込み'));
  assert.ok(!p.ids.results.innerHTML.includes('second-mock-key'));
});

test('SDK load failures clear the pending load and display an actionable error', async () => {
  const p = page();
  let removed = false;
  p.context.document.createElement = () => ({remove() {removed = true;}});
  p.context.document.head = {appendChild(script) {queueMicrotask(() => script.onerror());}};
  p.ids.placesKey.value = 'mock-key';
  p.display('reviews');
  await p.run('searchStores()');
  assert.equal(removed, true);
  assert.equal(p.context.window.initGourmetPlaces, undefined);
  assert.ok(p.ids.results.innerHTML.includes('取得できませんでした'));
});




test('expanded specialist filters select only matching brands and preserve button state', () => {
  const p=page();p.mode('localchain');
  for(const kind of ['寿司','とんかつ','カレー']) {
    p.pref('');p.familyKind(kind);
    assert.equal(p.ids.kind.value,'ローカルチェーン '+kind);
    assert.ok(p.run('chainCandidates().length')>1);
    assert.ok(p.run('chainCandidates()').every(c=>c.kind===kind));
    p.kind('ローカルチェーン '+kind);p.mode('localchain');
    assert.equal(p.ids.kind.value,'ローカルチェーン '+kind);
  }
  p.pref('三重');p.familyKind('ラーメン');
  assert.ok(!p.ids.chain.innerHTML.includes('藤一番'),'suspended Yokkaichi branch is excluded');
  p.pref('徳島');p.familyKind('うどん');
  assert.ok(!p.ids.chain.innerHTML.includes('鳴門うどん'),'Oita brand is not Naruto city udon');
});


test('GPS prompts only after click, stays on the page, and provides Android and web map actions',()=>{
 const p=page();p.ids.locBtn.fire('click');p.geolocate();assert.equal(p.context.window.location.href,'app');assert.equal(p.opened.length,0);assert.equal(p.ids.nearbyPanel.classList.contains('hidden'),false);
 p.ids.nearbyChahan.fire('click');assert.equal(mapsText(p.opened.at(-1).location.href),'チャーハン');
 p.ids.nearbySushi.fire('click');assert.equal(mapsText(p.opened.at(-1).location.href),'寿司店');
 p.query('辛くない');p.mode('ramen');p.ids.nearbyAndroid.fire('click');assert.equal(decodeURIComponent(p.context.window.location.href),'geo:35.400000,136.700000?q=辛くない ラーメン店');
 p.ids.locBtn.fire('click');assert.equal(p.run('STATE.coords'),null);assert.equal(p.ids.nearbyPanel.classList.contains('hidden'),true);assert.ok(![...p.saved.values()].some(x=>x.includes('35.4')));
});

test('late location callback after changing region cannot replace manual selection',()=>{
 const p=page();p.ids.locBtn.fire('click');p.pref('岐阜');p.geolocate();assert.equal(p.run('STATE.coords'),null);assert.equal(p.ids.pref.value,'岐阜');assert.equal(p.ids.nearbyPanel.classList.contains('hidden'),true);
});

test('GPS acquisition never auto-calls the paid review mode',()=>{
 const p=page();const requests=connectMockPlaces(p,()=>({places:[]}));p.display('reviews');p.ids.locBtn.fire('click');p.geolocate();assert.equal(requests.length,0);assert.equal(p.opened.length,0);
});
