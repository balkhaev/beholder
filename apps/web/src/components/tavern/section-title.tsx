export function SectionTitle({ index, title, id }: { index: string; title: string; id?: string }) {
  return <h2 id={id} tabIndex={id ? -1 : undefined} className="section-title"><span aria-hidden="true">{index}</span>{title}</h2>;
}
