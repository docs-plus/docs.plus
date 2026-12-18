import { Head, Html, Main, NextScript } from 'next/document'

import { THEME_BOOT_SCRIPT } from '@/lib/adminTheme'

export default function Document() {
  return (
    <Html lang="en" data-theme="docsplus">
      <Head>
        <meta charSet="utf-8" />
        <link rel="icon" href="/favicon.ico" />
      </Head>
      <body className="bg-base-100 text-base-content">
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        <Main />
        <NextScript />
      </body>
    </Html>
  )
}
