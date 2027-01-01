/**
 * Saves info from a reel in one list per kind, in Desktop\reelax\saved.
 * Plain code, no AI: the text the user approved is what ends up in the file.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const KINDS = ['opportunities', 'study', 'places', 'recipes', 'ideas'];
const FOLDER = path.join(os.homedir(), 'Desktop', 'reelax', 'saved');
const START = new RegExp(`^Save to (${KINDS.join('|')})\\.md:\\n\\n`);

// The website stores only the action's text, so its first line says which list it belongs in
function toSaveStep({ save, ...step }, link) {
  if (!KINDS.includes(save)) return step;
  return { ...step, action: `Save to ${save}.md:\n\n${step.action.replaceAll('\r\n', '\n').trim()}\n\nReel: ${link}` };
}

// Returns null when the step isn't one that saves info
function saveNote({ title, action, source }, folder = FOLDER) {
  const kind = START.exec(action)?.[1];
  if (!kind) return null;
  const file = path.join(folder, `${kind}.md`);
  const note = `## ${title.replace(/\s+/g, ' ').trim()}\n\n${action.replace(START, '')}\n${source ? `Source: ${source}\n` : ''}`;
  try {
    fs.mkdirSync(folder, { recursive: true });
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(note)) return { ok: true, result: `This was already in ${file}.` };
    fs.appendFileSync(file, `${note}\n`);
    return { ok: true, result: `Saved in ${file}.` };
  } catch (err) {
    return { ok: false, result: `Couldn't save to ${file} (${err.code ?? err.message}). Close the file if it's open, then approve this again.` };
  }
}

module.exports = { KINDS, toSaveStep, saveNote };
