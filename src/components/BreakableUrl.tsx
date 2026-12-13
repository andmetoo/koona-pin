import { Fragment } from "react";

/** A written-out address that wraps after a «/» rather than in the middle of a word; copied, it is unchanged. */
export function BreakableUrl({ url }: { url: string }) {
  return url.split(/(?<=\/)/).map((part, i) => (
    <Fragment key={i}>
      {part}
      <wbr />
    </Fragment>
  ));
}
