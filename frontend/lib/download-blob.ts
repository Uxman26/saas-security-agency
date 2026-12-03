/** File types by extension, so a saved file opens in the right app even if the server's type was lost. */
const TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  csv: 'text/csv;charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
};

export function downloadBlob(blob: Blob, filename: string) {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  const want = TYPES[ext];
  const file = want && !blob.type.startsWith(want.split(';')[0]) ? new Blob([blob], { type: want }) : blob;
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  // In the page and kept alive a while: some browsers (Safari, mobile) read the link
  // after click() returns, and an instantly revoked URL saves nothing or a broken file.
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 60_000);
}
