import type { ReactNode } from 'react'

/**
 * Typography for the legal documents. The app has no typography plugin, so
 * the element styles live here (Tailwind arbitrary variants), not in
 * globals.css.
 */
export function LegalDoc({ title, effectiveDate, children }: { title: string; effectiveDate?: string; children: ReactNode }) {
  return (
    <article
      className={[
        'text-gray-700 leading-relaxed',
        '[&_h2]:mt-10 [&_h2]:mb-3 [&_h2]:text-xl [&_h2]:font-bold [&_h2]:text-gray-800',
        '[&_h3]:mt-6 [&_h3]:mb-2 [&_h3]:font-bold [&_h3]:text-gray-800',
        '[&_p]:my-3',
        '[&_ul]:my-3 [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-6',
        '[&_ol]:my-3 [&_ol]:list-decimal [&_ol]:space-y-2 [&_ol]:pl-6',
        '[&_a]:font-semibold [&_a]:text-primary-600 [&_a]:underline [&_a]:underline-offset-2',
        '[&_table]:my-4 [&_table]:w-full [&_table]:text-sm',
        '[&_th]:border-b [&_th]:border-gray-300 [&_th]:py-2 [&_th]:pr-3 [&_th]:text-left [&_th]:align-top [&_th]:font-semibold',
        '[&_td]:border-b [&_td]:border-gray-100 [&_td]:py-2 [&_td]:pr-3 [&_td]:align-top',
      ].join(' ')}
    >
      <h1 className="mb-2 text-3xl font-extrabold text-gray-800">{title}</h1>
      {effectiveDate && <p className="!mt-0 text-sm text-gray-500">Effective {effectiveDate}</p>}
      {children}
    </article>
  )
}
