import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'Workflow Recorder',
  description: 'See how a repetitive task is really done, what it costs, and a first draft of the bot that could do it.',
};
export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
