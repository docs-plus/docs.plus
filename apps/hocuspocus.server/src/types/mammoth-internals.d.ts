// The mammoth internals the DOCX list import reads. None of them ships types.
declare module 'mammoth/lib/xml' {
  export interface XmlElement {
    name?: string
    children?: XmlElement[]
    attributes: Record<string, string | undefined>
    first: (name: string) => XmlElement | null | undefined
    firstOrEmpty: (name: string) => XmlElement
    getElementsByTagName: (name: string) => XmlElement[]
  }

  const xml: {
    Element: new (name: string, attributes: Record<string, string>) => XmlElement
    readString: (source: string, namespaces: unknown) => Promise<XmlElement>
  }
  export default xml
}

declare module 'mammoth/lib/docx/numbering-xml' {
  import type { XmlElement } from 'mammoth/lib/xml'

  export interface NumberingLevel {
    isOrdered: boolean
    level: string
  }

  interface Numbering {
    findLevel: (numId: string, level: string) => NumberingLevel | null | undefined
    findLevelByParagraphStyleId: (styleId: string) => NumberingLevel | null | undefined
  }

  const numberingXml: {
    readNumberingXml: (root: XmlElement, options: unknown) => Numbering
  }
  export default numberingXml
}
