import type { Issue, IssueCode, IssueSeverity } from '../domain/model';

interface IssueExtra {
  readonly sheet?: string;
  readonly cell?: string;
  readonly address?: string;
  readonly details?: Readonly<Record<string, unknown>>;
  /** Дополнительная часть id, если код + ячейка/адрес недостаточно уникальны. */
  readonly idSuffix?: string;
}

/**
 * Фабрика замечаний. Идентификатор строится из кода и места, поэтому он СТАБИЛЕН между импортами
 * одного и того же файла — на него можно опираться как на `key` в React-списке и при сохранении «снятых» замечаний.
 */
export function makeIssue(code: IssueCode, severity: IssueSeverity, message: string, extra: IssueExtra = {}): Issue {
  const place = extra.cell ?? extra.address ?? '';
  const id = [code, extra.sheet ? `${extra.sheet}!${place}` : place, extra.idSuffix].filter(Boolean).join(':');
  return {
    id,
    severity,
    code,
    message,
    ...(extra.sheet !== undefined && { sheet: extra.sheet }),
    ...(extra.cell !== undefined && { cell: extra.cell }),
    ...(extra.address !== undefined && { address: extra.address }),
    ...(extra.details !== undefined && { details: extra.details }),
  };
}

export const SEVERITY_ORDER: Readonly<Record<IssueSeverity, number>> = { error: 0, warning: 1, info: 2 };

/** Ошибки → предупреждения → справка; внутри группы порядок обнаружения сохраняется. */
export function sortIssues(issues: readonly Issue[]): Issue[] {
  return issues
    .map((issue, index) => ({ issue, index }))
    .sort((a, b) => SEVERITY_ORDER[a.issue.severity] - SEVERITY_ORDER[b.issue.severity] || a.index - b.index)
    .map((x) => x.issue);
}
