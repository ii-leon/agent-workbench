const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp']);

export function isImagePath(value: string): boolean {
  const clean = value.split(/[?#]/, 1)[0];
  return IMAGE_EXTENSIONS.has(clean.slice(clean.lastIndexOf('.')).toLowerCase());
}

export function imageName(value: string): string {
  return value.split('/').pop() || value;
}
