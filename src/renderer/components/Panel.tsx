import type { ReactNode } from 'react';

interface PanelProps {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
}

export function Panel({ title, action, children }: PanelProps): React.JSX.Element {
  return (
    <section className="panel">
      {title === undefined && action === undefined ? null : (
        <div className="panel-heading">
          {title === undefined ? <span /> : <h2>{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
