const { test } = require('node:test');
const assert = require('node:assert/strict');
const { findReel } = require('../helper/read');
const { reelCode, findCodes } = require('../server/link');

test('accepts reel links in the forms Instagram shares', () => {
  for (const link of [
    'https://www.instagram.com/reel/DgxqoPSTMrN/',
    'https://www.instagram.com/reel/DgxqoPSTMrN/?igsh=abc123==',
    ' https://instagram.com/reels/DgxqoPSTMrN ',
    'https://www.instagram.com/petergriffin.ai/reel/DgxqoPSTMrN/',
    'https://www.instagram.com/p/DgxqoPSTMrN/',
  ]) assert.equal(reelCode(link), 'DgxqoPSTMrN', link);
});

test('accepts share links, which the helper follows later', () => {
  for (const link of [
    'https://www.instagram.com/share/ENm4lvnBf', 'https://www.instagram.com/share/reel/ENm4lvnBf/?x=1', 'https://www.instagram.com/share/p/ENm4lvnBf',
  ]) assert.equal(reelCode(link), 'share_ENm4lvnBf', link);
  assert.equal(reelCode('https://www.instagram.com/reel/share_ENm4lvnBf/'), 'share_ENm4lvnBf', 'the form the helper passes on');
});

test('refuses anything else', () => {
  for (const link of [
    '', undefined, 'hello', 'https://www.instagram.com/petergriffin.ai/', 'javascript:alert(1)',
    'https://instagram.com.evil.test/reel/DgxqoPSTMrN/', 'https://evil.test/www.instagram.com/reel/DgxqoPSTMrN/',
    'https://www.instagram.com/share/', 'https://www.instagram.com/share/reel/', 'https://evil.test/share/ENm4lvnBf',
    'https://www.instagram.com/reel/DgxqoPSTMrN/../../x', 'https://www.instagram.com/reel/a"b&calc/',
  ]) assert.equal(reelCode(link), null, String(link));
});

test('links without https:// count, and what is not a reel is handed back', () => {
  const good = ['instagram.com/reel/AAAAA11111/?igsh=1', 'www.instagram.com/p/BBBBB22222', 'm.instagram.com/reel/CCCCC33333/', 'Instagram.com/reel/DDDDD44444'];
  assert.deepEqual(findCodes(`see ${good.join(', ')}`), { codes: ['AAAAA11111', 'BBBBB22222', 'CCCCC33333', 'DDDDD44444'], rejected: [] });
  const bad = ['https://evil.test/www.instagram.com/reel/EEEEE55555', 'notinstagram.com/reel/FFFFF66666', 'instagram.com/someone'];
  assert.deepEqual(findCodes(bad.join(' ')), { codes: [], rejected: bad });
  assert.deepEqual(findCodes('evil.test/www.instagram.com/reel/EEEEE55555').codes, []);
});

const page = data => `<title>Instagram</title><script type="application/json" data-x>${JSON.stringify(data)}</script>`;
const item = (code, caption) => ({
  code, user: { username: 'someone' }, caption: { text: caption }, video_versions: [{ url: `https://a.fbcdn.net/${code}.mp4` }],
});

test('picks the asked reel, not the suggested ones around it', () => {
  const reel = findReel(page({ more: [item('OTHER12345', 'no')], deep: { media: item('WANTED1234', 'yes') } }), 'WANTED1234');
  assert.equal(reel.caption, 'yes');
  assert.deepEqual(reel.pages, [{ video: 'https://a.fbcdn.net/WANTED1234.mp4' }]);
});

const picture = name => ({ image_versions2: { candidates: [{ url: `https://a.fbcdn.net/${name}.webp` }, { url: 'https://a.fbcdn.net/small.webp' }] } });
const post = { code: 'WANTED1234', user: { username: 'someone' }, caption: { text: 'swipe' } };

test('finds every page of a post in order, also when an emptier copy comes first', () => {
  const full = { ...post, ...picture('cover'), carousel_media: [picture('one'), { ...picture('still'), video_versions: [{ url: 'https://a.fbcdn.net/two.mp4' }] }, picture('three')] };
  assert.deepEqual(findReel(page({ a: { ...post, carousel_media_count: 3 }, b: full }), 'WANTED1234').pages, [
    { picture: 'https://a.fbcdn.net/one.webp' }, { video: 'https://a.fbcdn.net/two.mp4' }, { picture: 'https://a.fbcdn.net/three.webp' },
  ]);
  assert.deepEqual(findReel(page({ ...post, ...picture('only') }), 'WANTED1234').pages, [{ picture: 'https://a.fbcdn.net/only.webp' }]);
});

test('refuses a post with pages missing instead of planning from half of it', () => {
  const half = { ...post, carousel_media: [picture('one')], carousel_media_count: 3 };
  assert.throws(() => findReel(page(half), 'WANTED1234'), /only 1 of the 3 pages/);
});

test('says why a reel could not be read', () => {
  assert.throws(() => findReel(`<title>Post isn't available • Instagram</title>`, 'WANTED1234'), /removed/);
  assert.throws(() => findReel(page({ media: { code: 'WANTED1234' } }), 'WANTED1234'), /logging in/);
});
