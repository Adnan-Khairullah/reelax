const { test } = require('node:test');
const assert = require('node:assert/strict');
const { findReel } = require('../helper/read');
const { reelCode } = require('../server/link');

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

const page = data => `<title>Instagram</title><script type="application/json" data-x>${JSON.stringify(data)}</script>`;
const item = (code, caption) => ({
  code, user: { username: 'someone' }, caption: { text: caption }, video_versions: [{ url: `https://a.fbcdn.net/${code}.mp4` }],
});

test('picks the asked reel, not the suggested ones around it', () => {
  const reel = findReel(page({ more: [item('OTHER12345', 'no')], deep: { media: item('WANTED1234', 'yes') } }), 'WANTED1234');
  assert.equal(reel.caption, 'yes');
  assert.equal(reel.videoUrl, 'https://a.fbcdn.net/WANTED1234.mp4');
});

test('says why a reel could not be read', () => {
  assert.throws(() => findReel(`<title>Post isn't available • Instagram</title>`, 'WANTED1234'), /removed/);
  assert.throws(() => findReel(page({ media: { code: 'WANTED1234' } }), 'WANTED1234'), /logging in/);
});
