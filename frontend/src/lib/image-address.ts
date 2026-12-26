/**
 * An address for an `<img>` that shows `blob`. An SVG gets a `data:` one: opened by itself, a `blob:` address is a page
 * of the console's own, and a script in the file could read the session token there.
 */
export function imageAddress(blob: Blob): Promise<string> {
  if (!blob.type.includes('xml')) return Promise.resolve(URL.createObjectURL(blob));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
