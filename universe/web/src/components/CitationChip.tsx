import { chipLabel, UNVERIFIED_REASONS, type ChipCitation } from "../chat/answer";

// "!": a link inside an answer has its own colour and underline otherwise.
const READ = "border-zinc-300 bg-zinc-50 text-zinc-700! no-underline! hover:border-indigo-300 hover:text-indigo-700!";

interface Props {
  citation: ChipCitation;
  onOpenPage: (path: string, section?: string) => void;
}

/**
 * A citation in an answer: a link when the agent read what it names, crossed
 * out otherwise. Reading a source doesn't make the answer right, so a link
 * carries no tick and no green.
 */
export function CitationChip({ citation, onOpenPage }: Props) {
  const label = chipLabel(citation);
  const base = "mx-0.5 inline-flex max-w-[16rem] items-center gap-1 truncate rounded-full border px-2 py-px align-baseline text-xs";

  if ("pending" in citation) {
    return (
      <span className={`${base} border-zinc-200 bg-zinc-50 text-zinc-400`} title="Checking…">
        {label}
      </span>
    );
  }
  if (!citation.verified) {
    const why = citation.reason ? UNVERIFIED_REASONS[citation.reason] : "The agent didn't read this.";
    return (
      <span className={`${base} border-dashed border-zinc-300 bg-white text-zinc-400 line-through decoration-zinc-300`} title={why}>
        {label}
      </span>
    );
  }
  if (citation.page) {
    const { path, section } = citation.page;
    return (
      <button
        type="button"
        onClick={() => onOpenPage(path, section ?? undefined)}
        className={`${base} ${READ} cursor-pointer`}
        title={`The agent read ${path}${section ? ` › ${section}` : ""}. Click to check it yourself.`}
      >
        {label}
      </button>
    );
  }
  const source = citation.source;
  const read = `The agent read ${source ? `${source.id}: ${source.path}` : citation.raw} at the revision the knowledge base describes.`;
  // Only http(s) links from universe's own URL builder; opened without access to this page.
  if (source?.url && /^https?:\/\//.test(source.url)) {
    return (
      <a
        href={source.url}
        target="_blank"
        rel="noopener noreferrer"
        className={`${base} ${READ}`}
        title={`${read} Click to check it yourself on its git host.`}
      >
        {label}
        <span aria-hidden className="text-zinc-400">↗</span>
      </a>
    );
  }
  return (
    <span className={`${base} border-zinc-300 bg-zinc-50 text-zinc-700`} title={read}>
      {label}
    </span>
  );
}
