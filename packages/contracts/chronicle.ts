import type { ChroniclePractice, ChronicleSetup, ChronicleStep, Resident } from './index.ts';

export function chronicleSteps(terms: ChroniclePractice['terms']): ChronicleStep[] {
  return terms.activity.kind === 'program' ? terms.activity.steps : [terms.activity];
}

export function chronicleParticipants(terms: ChroniclePractice['terms'], society: ChronicleSetup['society']): Resident[] {
  const people = new Set(terms.workers.map(worker => worker.resident));
  if (society === 'v3') for (const step of chronicleSteps(terms)) {
    if (step.kind === 'exchange') {
      people.add(step.from);
      people.add(step.to);
    }
  }
  return [...people];
}
