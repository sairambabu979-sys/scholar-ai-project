import Link from "next/link";
import { Fragment } from "react";
import { Sky } from "@/components/sky/sky";

const SHORT_TITLE = 24; // characters
const LONG_TITLE = 60;
const LETTER_MS = 35;
const LINE_MS = 500;

/**
 * One line of the headline, coming into focus from left to right: letter by letter when it is short,
 * word by word when it is long. Cut into pieces it would be read out in pieces, so it is hidden from
 * screen readers, and whatever holds it gives them the whole text.
 */
function Line({ text, className, delay = 0 }: { text: string; className: string; delay?: number }) {
  const short = text.length <= SHORT_TITLE;
  const words = text.split(/\s+/).filter(Boolean);
  const pieces = words.map((word) => (short ? [...word] : [word]));
  const count = pieces.flat().length;
  const step = Math.min(LETTER_MS, LINE_MS / count);
  return (
    <span className={`hero-line ${className}`} aria-hidden="true">
      {pieces.map((word, w) => {
        const before = pieces.slice(0, w).flat().length;
        return (
          <Fragment key={w}>
            {w > 0 ? " " : null}
            <span className="hero-word">
              {word.map((piece, i) => (
                <span
                  key={i}
                  className="hero-piece"
                  style={{ animationDelay: `${Math.round(delay + (before + i) * step)}ms` }}
                >
                  {piece}
                </span>
              ))}
            </span>
          </Fragment>
        );
      })}
    </span>
  );
}

/** The opening of every page: the sky, the floating class pages and a headline in two styles. */
export function Hero(props: {
  label: string;
  /** The page's name. Given as two parts, it fills both lines. */
  title: string | readonly [string, string];
  titleTestId?: string;
  /** What is true right now. It is the second line when the name needs only one. */
  now?: string;
  /** The second line is one long word, so it is set smaller to stay in one piece. */
  wide?: boolean;
  /** The page one level up. Pages under another page are named by the student or a teacher, so their
      titles can be long and are set smaller. */
  back?: { href: string; label: string };
  children?: React.ReactNode;
}) {
  const { label, title, titleTestId, now, wide, back, children } = props;
  const [first, second] = typeof title === "string" ? [title] : title;
  const size = back
    ? first.length > LONG_TITLE
      ? "hero-long"
      : "hero-item"
    : wide
      ? "hero-wide"
      : "";
  return (
    <section className={`hero hero-full-bleed ${size}`} aria-label={label}>
      <Sky />
      <div className="hero-inner">
        <div className="hero-copy">
          {back ? (
            <p className="hero-back">
              <Link href={back.href}>← {back.label}</Link>
            </p>
          ) : null}
          <h1 data-testid={titleTestId} aria-label={second ? `${first} ${second}` : first}>
            <Line text={first} className="hero-serif" />
            {second ? (
              <>
                {" "}
                <Line text={second} className="hero-sans" delay={120} />
              </>
            ) : null}
          </h1>
          {now ? (
            <p className="hero-now">
              <span className="visually-hidden">{now}</span>
              <Line text={now} className="hero-sans" delay={120} />
            </p>
          ) : null}
        </div>
        {children ? <div className="hero-aside">{children}</div> : null}
      </div>
    </section>
  );
}
