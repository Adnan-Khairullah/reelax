// instagram.com/share/ links carry a token instead of the code, so they don't count.
// Returns the reel's code, or null when the text isn't an Instagram reel or post link
function reelCode(link) {
  let url;
  try { url = new URL(String(link).trim()); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || !/^(www\.|m\.)?instagram\.com$/.test(url.hostname)) return null;
  return /^\/(?:(?!share\/)[\w.]+\/)?(?:reels?|p|tv)\/([\w-]{5,40})\/?$/.exec(url.pathname)?.[1] ?? null;
}

// Finds every reel in pasted text, however the links are separated
function findCodes(text) {
  const links = String(text).match(/https?:\/\/[^\s<>"',;]+/g) ?? [];
  const codes = links.map(reelCode);
  return { codes: [...new Set(codes.filter(Boolean))], wrong: codes.filter(code => !code).length };
}

module.exports = { reelCode, findCodes };
