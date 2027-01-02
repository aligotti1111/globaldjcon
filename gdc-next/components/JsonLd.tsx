// JsonLd — renders a schema.org JSON-LD <script> into the page. Search engines
// and AI assistants read this structured data to understand what a page is
// about (here: a DJ as a local service provider, or a list of DJs in a city).
//
// Server component, no client JS. The JSON is escaped so a '<' inside any field
// (e.g. a bio) can't break out of the <script> tag.

export default function JsonLd({ data }: { data: Record<string, unknown> | Record<string, unknown>[] }) {
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: json }} />;
}
