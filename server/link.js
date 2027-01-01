// Returns the reel's code, or null when the text isn't an Instagram reel or post link.
// A share link has a token instead, returned as "share_TOKEN": the helper finds the reel behind it.
function reelCode(link) {
  let url;
  try { url = new URL(String(link).trim()); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || !/^(www\.|m\.)?instagram\.com$/.test(url.hostname)) return null;
  const token = /^\/share\/(?:(?:reel|p)\/)?([\w-]{5,34})\/?$/.exec(url.pathname)?.[1];
  if (token) return `share_${token}`;
  return /^\/(?:(?!share\/)[\w.]+\/)?(?:reels?|p|tv)\/([\w-]{5,40})\/?$/.exec(url.pathname)?.[1] ?? null;
}

// Finds every reel in pasted text, however the links are separated. Instagram links may lack the https://
function findCodes(text) {
  const links = String(text).match(/(?:https?:\/\/|(?<![^\s<>"',;])[\w.-]*instagram\.com\/)[^\s<>"',;]+/gi) ?? [];
  const codes = links.map(link => reelCode(/^https?:/i.test(link) ? link : `https://${link}`));
  return { codes: [...new Set(codes.filter(Boolean))], rejected: links.filter((link, i) => !codes[i]) };
}

module.exports = { reelCode, findCodes };
