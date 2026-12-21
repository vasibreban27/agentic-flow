import { relativePath } from './paths.js';

// Compare conservatively across the supported Windows and Linux hosts. A path
// differing only by case or Unicode composition is treated as the same scope.
function parts(input: string): string[] {
  return relativePath(input).normalize('NFC').toLowerCase().split('/');
}

export function scopesOverlap(left: readonly string[], right: readonly string[]): boolean {
  return left.some(a => right.some(b => {
    const first = parts(a);
    const second = parts(b);
    return first.slice(0, second.length).join('/') === second.join('/')
      || second.slice(0, first.length).join('/') === first.join('/');
  }));
}
