import { DefaultScheduler } from 'ts-fsrs';

export type Scheduler = Awaited<ReturnType<typeof DefaultScheduler>>;
export type FSRSCard = Parameters<Scheduler['review']>[0]['card'];
export type SavedFSRSCard = Omit<FSRSCard, 'dueAt' | 'lastReviewAt'> & {
  dueAt: string;
  lastReviewAt: string | null;
};

let schedulerPromise: ReturnType<typeof DefaultScheduler> | undefined;

export function getFsrsScheduler() {
  schedulerPromise ??= DefaultScheduler({
    version: 'FSRS-7',
    desiredRetention: 0.9,
    enableShortTerm: true,
    learningSteps: ['1m', '10m'],
    relearningSteps: ['10m'],
    enableFuzz: false,
    maximumInterval: 36_500,
  });
  return schedulerPromise;
}
