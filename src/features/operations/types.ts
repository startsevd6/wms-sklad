import type { Snapshot } from '../../domain/events';

export interface Notice {
  kind: 'ok' | 'err';
  text: string;
}

export interface FormProps {
  snapshot: Snapshot;
  operator: string;
  notify: (n: Notice) => void;
}