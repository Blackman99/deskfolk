//! A `TextView` `MarkdownPlugin` that renders external `http(s)` links as native nested `Text`
//! spans carrying `on_context_menu` (alongside `on_press`, `on_mouse_enter` and a hover hint).
//!
//! Returning `text(...)` directly from `MarkdownPlugin::render` keeps each link as a true nested
//! text span inside its paragraph (wrapping across lines and participating in character selection),
//! unlike JS `renderCustom` which wraps its output in a `View` attachment box (`￼`).

use std::time::Duration;

use nsh_base::text_view::{CustomNode, Inline, MarkdownPlugin, MarkdownPlugins, ParseContext, mdast};
use nsh_core::prelude::*;

use super::ext_links::is_external_http_url;

const WEB_LINK_NODE: &str = "weblink";
const HINT_DELAY: Duration = Duration::from_millis(500);

/// A left click / tap on an external `http(s)` link inside `WebLinks`.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct WebLinkPressEvent {
    /// The link's destination URL.
    pub url: SharedString,
}

/// A right click (secondary button / context-menu request) on an external `http(s)` link.
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct WebLinkMenuEvent {
    /// The link's destination URL.
    pub url: SharedString,
    /// Pointer X in root window coordinates.
    pub x: f32,
    /// Pointer Y in root window coordinates.
    pub y: f32,
}

/// The pointer entered an external `http(s)` link (for origin preconnect).
#[derive(Debug, Clone, Default, PartialEq, JsObject)]
pub struct WebLinkHoverEvent {
    /// The link's destination URL.
    pub url: SharedString,
}

/// Events emitted by [`WebLinks`].
#[derive(Debug, Clone, PartialEq, Event)]
pub enum WebLinksEvent {
    /// An external `http(s)` link was pressed.
    LinkPress(WebLinkPressEvent),
    /// A context menu was requested on an external `http(s)` link.
    LinkMenu(WebLinkMenuEvent),
    /// The pointer entered an external `http(s)` link.
    LinkHover(WebLinkHoverEvent),
}

/// Props for [`WebLinks`].
#[derive(Debug, Clone, PartialEq, Props)]
pub struct WebLinksProps {
    /// Tailwind classes applied to each external link's `Text` span.
    #[prop(default)]
    pub link_class: Prop<Option<SharedString>>,
    /// Tailwind classes applied to inline code spans inside an external link.
    #[prop(default)]
    pub code_class: Prop<Option<SharedString>>,
    /// Content holding the `TextView`s that inherit this link plugin (made while placed so they find its context).
    #[prop(lazy)]
    pub children: Prop<Children>,
}

/// Gives every `TextView` below it right-clickable external `http(s)` links rendered as native
/// nested `Text` spans so they wrap across lines, stay selectable, and open a link menu on right
/// click before any outer selection or message/pane menu.
#[component]
pub fn WebLinks(props: WebLinksProps, cx: Scope<WebLinksEvent>) -> impl IntoElement {
    provide_context(MarkdownPlugins::new().with(WebLinkPlugin {
        link_class: props.link_class,
        code_class: props.code_class,
        scope: cx,
    }));
    view().child(props.children)
}

struct WebLinkPlugin {
    link_class: Prop<Option<SharedString>>,
    code_class: Prop<Option<SharedString>>,
    scope: Scope<WebLinksEvent>,
}

fn can_render_as_web_link(content: &[Inline]) -> bool {
    if content.is_empty() {
        return false;
    }
    content.iter().all(|node| match node {
        Inline::Text { .. } | Inline::Code { .. } | Inline::Keyboard { .. } | Inline::Break => true,
        Inline::Strong { content }
        | Inline::Emphasis { content }
        | Inline::Strikethrough { content }
        | Inline::Underline { content }
        | Inline::Superscript { content }
        | Inline::Subscript { content }
        | Inline::Small { content }
        | Inline::Highlight { content, .. }
        | Inline::TextStyle { content, .. } => can_render_as_web_link(content),
        Inline::Link { .. } | Inline::Image(_) | Inline::Math { .. } | Inline::FootnoteReference { .. } | Inline::Custom(_) => false,
        _ => false,
    })
}

fn plain_inline_text(content: &[Inline], out: &mut String) {
    for node in content {
        match node {
            Inline::Text { text } | Inline::Keyboard { text } => out.push_str(text),
            Inline::Code { code } => out.push_str(code),
            Inline::Break => out.push('\n'),
            Inline::Strong { content }
            | Inline::Emphasis { content }
            | Inline::Strikethrough { content }
            | Inline::Underline { content }
            | Inline::Superscript { content }
            | Inline::Subscript { content }
            | Inline::Small { content }
            | Inline::Highlight { content, .. }
            | Inline::TextStyle { content, .. }
            | Inline::Link { content, .. } => plain_inline_text(content, out),
            Inline::Image(_) | Inline::Math { .. } | Inline::FootnoteReference { .. } | Inline::Custom(_) => {}
            _ => {}
        }
    }
}

fn render_inlines(content: &[Inline], code_class: Prop<Option<SharedString>>) -> Vec<AnyElement> {
    content
        .iter()
        .map(|node| match node {
            Inline::Text { text: s } => text(s.clone()).into_element(),
            Inline::Strong { content } => text("").children(render_inlines(content, code_class)).font_weight(FontWeight::SEMIBOLD).into_element(),
            Inline::Emphasis { content } => text("").children(render_inlines(content, code_class)).italic().into_element(),
            Inline::Strikethrough { content } => text("").children(render_inlines(content, code_class)).line_through().into_element(),
            Inline::Underline { content } => text("").children(render_inlines(content, code_class)).underline().into_element(),
            Inline::Superscript { content } | Inline::Subscript { content } => text("").children(render_inlines(content, code_class)).text_size(rems(0.75)).into_element(),
            Inline::Small { content } => text("").children(render_inlines(content, code_class)).text_size(px(13.0)).into_element(),
            Inline::Highlight { content, .. } | Inline::TextStyle { content, .. } => text("").children(render_inlines(content, code_class)).into_element(),
            Inline::Code { code } => text(code.clone()).app_class(move || code_class.get()).into_element(),
            Inline::Keyboard { text: keys } => text(keys.clone()).app_class(move || code_class.get()).into_element(),
            Inline::Break => text("\n").into_element(),
            Inline::Link { .. } | Inline::Image(_) | Inline::Math { .. } | Inline::FootnoteReference { .. } | Inline::Custom(_) => text("").into_element(),
            _ => text("").into_element(),
        })
        .collect()
}

fn split_url_hint(url: &str) -> (&str, &str) {
    let Some(scheme_end) = url.find("://") else {
        return (url, "");
    };
    let after_scheme = scheme_end + 3;
    match url[after_scheme..].find(['/', '?', '#']) {
        Some(off) => url.split_at(after_scheme + off),
        None => (url, ""),
    }
}

fn url_hint(url: SharedString, title: Option<SharedString>) -> Overlay {
    let (head, rest) = split_url_hint(&url);
    let head = SharedString::from(head.to_owned());
    let rest = SharedString::from(rest.to_owned());
    let title = title.filter(|t| !t.trim().is_empty());
    overlay()
        .hint(HINT_DELAY)
        .placement(Placement::Bottom)
        .offset(px(20.0))
        .margin(px(8.0))
        .pointer_events(PointerEvents::None)
        .child(
            view()
                .accessible(false)
                .select_none()
                .max_w(px(360.0))
                .gap(px(2.0))
                .px(px(9.0))
                .py(px(5.0))
                .app_class(Some(SharedString::from("bg-pane border border-line rounded-(--radius-sm)")))
                .shadow_md()
                .when_some(title, |v, title| {
                    v.child(
                        text(title)
                            .app_class(Some(SharedString::from("text-[12px] font-semibold leading-[1.4] text-ink")))
                            .number_of_lines(1u32),
                    )
                })
                .child(
                    view()
                        .flex_row()
                        .direction(LayoutDirection::Ltr)
                        .child(
                            text(head)
                                .flex_shrink_0()
                                .number_of_lines(1u32)
                                .writing_direction(WritingDirection::Ltr)
                                .app_class(Some(SharedString::from("text-[12px] leading-[1.45] text-ink-muted"))),
                        )
                        .when(!rest.is_empty(), |v| {
                            v.child(
                                text(rest)
                                    .flex_shrink(1.0)
                                    .min_w(px(0.0))
                                    .number_of_lines(1u32)
                                    .text_overflow(nsh_core::EllipsizeMode::Middle)
                                    .writing_direction(WritingDirection::Ltr)
                                    .app_class(Some(SharedString::from("text-[12px] leading-[1.45] text-ink-muted"))),
                            )
                        }),
                ),
        )
}

impl MarkdownPlugin for WebLinkPlugin {
    fn name(&self) -> &str {
        "deskfolk-web-links"
    }

    fn inline(&self, node: &mdast::Node, cx: &mut ParseContext<'_>) -> Option<Inline> {
        let mdast::Node::Link(link) = node else {
            return None;
        };
        let url = link.url.trim();
        if !is_external_http_url(url) {
            return None;
        }
        let content = cx.inlines(&link.children);
        if !can_render_as_web_link(&content) {
            return None;
        }
        let mut plain = String::new();
        plain_inline_text(&content, &mut plain);
        let mut custom = CustomNode::new(WEB_LINK_NODE).with_attribute("url", url).with_text(plain);
        if let Some(title) = link.title.as_deref().filter(|t| !t.is_empty()) {
            custom = custom.with_attribute("title", title);
        }
        custom.content = content;
        Some(Inline::Custom(custom))
    }

    fn render(&self, node: &CustomNode) -> Option<AnyElement> {
        if node.name != WEB_LINK_NODE {
            return None;
        }
        let url = SharedString::from(node.attributes.get("url").cloned().unwrap_or_default());
        let title = node.attributes.get("title").cloned().map(SharedString::from);
        let base = match node.content.as_slice() {
            [] => text(node.text.clone()),
            [Inline::Text { text: s }] => text(s.clone()),
            content => text("").children(render_inlines(content, self.code_class)),
        };
        let link_class = self.link_class;
        let scope = self.scope;
        let press_url = url.clone();
        let menu_url = url.clone();
        let hover_url = url.clone();
        let hint = (!url.is_empty()).then(|| url_hint(url.clone(), title.clone()));
        let el = base
            .app_class(move || link_class.get())
            .role(AccessibilityRole::Link)
            .test_id("md-web-link")
            .when_some(title, |t, title| t.hint(title))
            .when_some(hint, |t, hint| t.child(hint))
            .on_mouse_enter(move |_: &MouseEvent| {
                if !hover_url.is_empty() {
                    scope.emit(WebLinksEvent::LinkHover(WebLinkHoverEvent { url: hover_url.clone() }));
                }
            })
            .on_press(move |_: &PressEvent| {
                if !press_url.is_empty() {
                    scope.emit(WebLinksEvent::LinkPress(WebLinkPressEvent { url: press_url.clone() }));
                }
            })
            .on_context_menu(move |e: &ContextMenuEvent| {
                if !menu_url.is_empty() {
                    scope.emit(WebLinksEvent::LinkMenu(WebLinkMenuEvent {
                        url: menu_url.clone(),
                        x: e.page_position.x.0,
                        y: e.page_position.y.0,
                    }));
                }
            });
        Some(el.into_element())
    }
}

#[cfg(test)]
mod tests {
    use nsh_base::text_view::{Block, Inline, MarkdownPlugins, Parser, mdast};

    use super::{WEB_LINK_NODE, can_render_as_web_link, plain_inline_text};

    struct ParseOnlyPlugin;

    impl nsh_base::text_view::MarkdownPlugin for ParseOnlyPlugin {
        fn name(&self) -> &str {
            "parse-only"
        }

        fn inline(&self, node: &mdast::Node, cx: &mut nsh_base::text_view::ParseContext<'_>) -> Option<Inline> {
            let mdast::Node::Link(link) = node else {
                return None;
            };
            let url = link.url.trim();
            if !super::super::ext_links::is_external_http_url(url) {
                return None;
            }
            let content = cx.inlines(&link.children);
            if !can_render_as_web_link(&content) {
                return None;
            }
            let mut plain = String::new();
            plain_inline_text(&content, &mut plain);
            let mut custom = nsh_base::text_view::CustomNode::new(WEB_LINK_NODE).with_attribute("url", url).with_text(plain);
            if let Some(title) = link.title.as_deref().filter(|t| !t.is_empty()) {
                custom = custom.with_attribute("title", title);
            }
            custom.content = content;
            Some(Inline::Custom(custom))
        }
    }

    #[test]
    fn rewrites_http_links_preserving_formatting_and_leaves_non_http_and_images_alone() {
        let plugins = MarkdownPlugins::new().with(ParseOnlyPlugin);
        let parser = Parser::new().plugins(&plugins);
        let doc = parser.markdown(
            "See [**Docs** `v2`](https://example.com/docs \"Guide\"), [top](#top), [mail](mailto:a@b.com), [![badge](https://x.dev/b.png)](https://x.dev).",
        );
        let Some(Block::Paragraph { content, .. }) = doc.blocks.first() else {
            panic!("expected paragraph");
        };
        let customs: Vec<_> = content
            .iter()
            .filter_map(|i| match i {
                Inline::Custom(node) if node.name == WEB_LINK_NODE => Some(node),
                _ => None,
            })
            .collect();
        assert_eq!(customs.len(), 1);
        assert_eq!(customs[0].attributes.get("url").map(String::as_str), Some("https://example.com/docs"));
        assert_eq!(customs[0].attributes.get("title").map(String::as_str), Some("Guide"));
        assert_eq!(customs[0].text, "Docs v2");
        assert_eq!(customs[0].content.len(), 3);

        let native_urls: Vec<_> = content
            .iter()
            .filter_map(|i| match i {
                Inline::Link { url, .. } => Some(url.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(native_urls, vec!["#top", "mailto:a@b.com", "https://x.dev"]);
    }
}
