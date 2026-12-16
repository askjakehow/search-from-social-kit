/** The small HTML subset renderers accept. Attributes are allowed only on links. */
export function safeArticleHtml(html: string): boolean {
  return !html.replace(/<[^>]*>/g, tag => {
    if (/^<\/?(?:p|h2|h3|ul|ol|li|strong|em|br|blockquote)\s*\/?>$/i.test(tag) || /^<\/a\s*>$/i.test(tag)) return "";
    if (/^<a\s+href="(?:\/(?!\/)[^"<>\s]*|https:\/\/[^"<>\s]+)"\s*>$/i.test(tag)) return "";
    return "<unsafe>";
  }).includes("<");
}
