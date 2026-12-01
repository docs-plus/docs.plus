import { Head, Html, Main, NextScript } from 'next/document'

// Runs before hydration to prevent light-mode flash when the admin uses dark theme.
const THEME_BOOT_SCRIPT = `(function(){try{var s=JSON.parse(localStorage.getItem('admin-ui-storage')||'{}');var t=(s.state&&s.state.theme);if(t==='docsplus'||t==='docsplus-dark'){document.documentElement.setAttribute('data-theme',t)}else if(window.matchMedia&&window.matchMedia('(prefers-color-scheme:dark)').matches){document.documentElement.setAttribute('data-theme','docsplus-dark')}}catch(e){}})()`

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
