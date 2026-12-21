import type { Metadata } from 'next';
import Link from 'next/link';
import { Logo } from '../logo';

export const metadata: Metadata = { title: 'Privacy | Workflow Recorder' };
export default function Privacy() {
  return (
    <>
      <nav><div><Link href="/"><Logo /></Link></div></nav>
      <main className="prose">
        <h1>Privacy</h1>
        <p className="lede">Workflow Recorder has no account and no server that receives your data. What it notices stays on your computer.</p>
        <h2>What it keeps</h2>
        <p>To spot repeats, it keeps a list of the pages you visit and the buttons, links and fields you use, for up to 14 days. It stores site addresses, page paths, button names and field labels as they appear. Record numbers and search terms are removed from addresses.</p>
        <h2>What you type and copy</h2>
        <p>Text you type, copy or pick is turned into a scrambled code before it is saved, so it can tell that two values match without storing them. The readable text is held in memory only, so a task can be repeated, and is gone when Chrome closes.</p>
        <p>There is one exception. When you run a task, values that are the same every time are saved on your computer so you aren’t asked again. Removing the task deletes them.</p>
        <h2>What it never reads</h2>
        <p>Passwords, card fields, one-time codes and private windows.</p>
        <h2>What could still show</h2>
        <p>Some sites put what you look up into the page address, such as wikipedia.org/wiki/Volcano. That address is kept as it appears, and so is a person’s name used as a button label. Check a report before you share it.</p>
        <h2>When data leaves the extension</h2>
        <p>Only if you choose “Time and cost”. That opens a report on this website and hands it the task. The report is worked out inside your browser and is not uploaded.</p>
        <h2>Your controls</h2>
        <p>Switch it off, ignore a site, or delete everything with “Forget it all” in the extension’s settings. Removing the extension deletes everything too.</p>
        <p>Questions: <a href="mailto:saiaashishb@gmail.com">saiaashishb@gmail.com</a></p>
      </main>
    </>
  );
}
