// Words on the clipboard with real links in them (4 Nov 2026). Adam: "if we just paste the text into an email, then the actual link is just gonna be a
// text that they need to copy." Gmail's compose link only takes plain text, so the Email button copies the words as rich text and opens Gmail with the
// address and subject; he presses ⌘V. Chats make their own links, so they get the same copy and read the plain part.

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** One <div> a line, as Gmail writes its own lines, every http(s) link a real link. */
export function wordsToHtml(text: string): string {
  return text.split("\n").map((line) => {
    if (!line.trim()) return "<div><br></div>";
    const parts = line.split(/(https?:\/\/[^\s<>"]+)/g);
    return `<div>${parts.map((p, i) => (i % 2 ? `<a href="${esc(p)}">${esc(p)}</a>` : esc(p))).join("")}</div>`;
  }).join("");
}

export async function copyWords(text: string): Promise<void> {
  try {
    await navigator.clipboard.write([new ClipboardItem({
      "text/html": new Blob([wordsToHtml(text)], { type: "text/html" }),
      "text/plain": new Blob([text], { type: "text/plain" }),
    })]);
  } catch {
    await navigator.clipboard.writeText(text);
  }
}
