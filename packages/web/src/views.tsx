import { STATE_LABELS, WORKFLOW_ORDER, type WorkflowState } from './types.js';

export interface TimelineHistoryEntry {
  timestamp: string;
  from: string;
  to: string;
  reason: string;
}

export function StatusTimeline({
  history,
  current,
}: {
  history: TimelineHistoryEntry[];
  current: WorkflowState;
}) {
  const currentIndex = WORKFLOW_ORDER.indexOf(current);
  return (
    <div className="timeline">
      <ol className="stepper">
        {WORKFLOW_ORDER.map((state, index) => {
          const reached = index <= currentIndex;
          const isCurrent = index === currentIndex;
          return (
            <li
              key={state}
              className={isCurrent ? 'step current' : reached ? 'step reached' : 'step'}
            >
              <span className="step-dot" />
              <span className="step-label">{STATE_LABELS[state]}</span>
            </li>
          );
        })}
      </ol>
      {history.length > 0 && (
        <ul className="history">
          {history.slice(-6).reverse().map((entry, index) => (
            <li key={index}>
              <code>{entry.from} → {entry.to}</code> {entry.reason}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
