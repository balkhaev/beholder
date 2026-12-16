export function SectionTitle({ title, id }: { title: string; id?: string }) {
  return <h2 id={id} tabIndex={id ? -1 : undefined} className="section-title">{title}</h2>;
}
