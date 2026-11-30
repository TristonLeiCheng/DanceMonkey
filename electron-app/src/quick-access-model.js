(function (root, factory) {
  const model = factory();
  if (typeof module === "object" && module.exports) module.exports = model;
  else root.DMQuickAccess = model;
})(typeof window === "undefined" ? globalThis : window, function () {
  function normalizeAliases(value) {
    const values = Array.isArray(value) ? value : String(value || "").split(/[,，;；\n]+/);
    return [...new Set(values.map((item) => String(item).trim()).filter(Boolean))];
  }

  // Enrich saved entries on read, including configurations created before aliases existed.
  function enrichLinks(links, defaults) {
    const catalog = new Map();
    for (const item of defaults) {
      const previous = catalog.get(item.path);
      catalog.set(item.path, {
        description: previous?.description || item.description || "",
        aliases: normalizeAliases([...(previous?.aliases || []), item.name, ...normalizeAliases(item.aliases)]),
      });
    }
    return links.map((item) => {
      const preset = catalog.get(item.path);
      return {
        ...item,
        description: item.description || preset?.description || "",
        aliases: normalizeAliases(item.aliases ?? preset?.aliases)
          .filter((alias) => alias !== item.name),
      };
    });
  }

  function subtitle(link) {
    if (String(link.description || "").trim()) return link.description;
    const target = String(link.path || "");
    if (/^https?:\/\//i.test(target)) {
      try { return new URL(target).host; } catch { return target; }
    }
    return target.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || target;
  }

  function searchScore(link, query) {
    const names = [link.name, ...normalizeAliases(link.aliases)].map((name) => String(name || "").toLowerCase());
    if (names.includes(query)) return 4;
    if (names.some((name) => name.includes(query))) return 3;
    if (`${link.description || ""} ${link.group || ""} ${link.typeName || ""} ${normalizeAliases(link.tags).join(' ')}`.toLowerCase().includes(query)) return 2;
    return String(link.path || "").toLowerCase().includes(query) ? 1 : 0;
  }

  function filterLinks(links, { query = "", filter = "all", sort = "pinned", deduplicate = true } = {}) {
    const text = query.trim().toLowerCase();
    const ranked = links
      .filter((link) => filter === "all" || (filter === "pinned" ? link.pinned : link.category === filter))
      .map((link) => ({ link, score: text ? searchScore(link, text) : 0 }))
      .filter((entry) => !text || entry.score > 0)
      .sort((a, b) => {
        if (a.score !== b.score) return b.score - a.score;
        const left = a.link, right = b.link;
        const byName = () => left.name.localeCompare(right.name, "zh-CN");
        if (sort === "manual") return (left.order || 0) - (right.order || 0) || String(left.id).localeCompare(String(right.id));
        if (sort === "name") return byName();
        if (sort === "clicks") return (right.clickCount || 0) - (left.clickCount || 0) || byName();
        if (sort === "recent") return String(right.lastClicked || "").localeCompare(String(left.lastClicked || "")) || byName();
        return Number(right.pinned) - Number(left.pinned) || (right.clickCount || 0) - (left.clickCount || 0) || byName();
      });
    const seen = new Set();
    return ranked.filter(({ link }) => {
      if (!deduplicate || !text || !link.path) return true;
      // Only collapse exact destinations in search. Query strings and fragments can identify different apps.
      if (seen.has(link.path)) return false;
      seen.add(link.path);
      return true;
    }).map(({ link }) => link);
  }

  return { normalizeAliases, enrichLinks, subtitle, filterLinks };
});
