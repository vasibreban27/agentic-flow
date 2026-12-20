import type { Plan, State } from '../contracts/schemas.js';
import { relativePath } from '../policy/paths.js';
import { assertConsistent } from './transitions.js';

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

// Select from a single checkpoint. A dependent task cannot enter the same wave
// as its prerequisite: dependencies must already be verified in the input state.
export function selectWave(state: State, plan: Plan, maxParallel: number, maxAttempts: number): string[] {
  if (!Number.isInteger(maxParallel) || maxParallel < 1 || maxParallel > 2) throw new Error('Invalid maxParallel');
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 2) throw new Error('Invalid maxAttempts');
  assertConsistent(state, plan);
  if (state.status !== 'running') throw new Error('Wave selection requires a running build');
  if (state.tasks.some(task => task.status === 'running' || task.status === 'built')) {
    throw new Error('Cannot select a wave while an active task exists');
  }

  const progress = new Map(state.tasks.map(task => [task.id, task]));
  const chosen: Plan['tasks'] = [];
  for (const task of plan.tasks) {
    const current = progress.get(task.id);
    if (current === undefined || !['pending', 'blocked'].includes(current.status) || current.attempts >= maxAttempts) continue;
    if (task.dependsOn.some(id => progress.get(id)?.status !== 'verified')) continue;
    if (chosen.length >= maxParallel) break;
    if (chosen.some(other => scopesOverlap(task.owns, other.owns))) continue;
    // Sensitive work needs its own review gate; do not share its execution wave.
    if (chosen.length > 0 && (task.risk === 'sensitive' || chosen[0]?.risk === 'sensitive')) continue;
    chosen.push(task);
  }
  return chosen.map(task => task.id);
}
