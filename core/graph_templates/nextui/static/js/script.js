(function (nx) {

    data = JSON.parse(data);

    // ------------------------------------------------------------
    // Optional overlay: arbitrary JSON inlined by `clab graph --data-overlay`.
    // Recognised top-level shape (all keys optional):
    //   {
    //     "nodes": { "<nodeName>": { ... arbitrary kv ... }, ... },
    //     "links": { "<src>:<srcIf>__<tgt>:<tgtIf>": { ... }, ... }
    //   }
    // Anything else is exposed at window.overlay for custom templates.
    // ------------------------------------------------------------
    var overlay = (typeof window !== 'undefined' && window.overlay) ? window.overlay : null;

    function overlayForNode(name) {
        if (!overlay || !overlay.nodes) return null;
        return overlay.nodes[name] || null;
    }
    function overlayForLink(lk) {
        if (!overlay || !overlay.links) return null;
        // Try canonical key first, then reversed (overlay author may flip).
        var a = lk.source + ':' + lk.source_endpoint + '__' + lk.target + ':' + lk.target_endpoint;
        var b = lk.target + ':' + lk.target_endpoint + '__' + lk.source + ':' + lk.source_endpoint;
        return overlay.links[a] || overlay.links[b] || null;
    }

    // ------------------------------------------------------------
    // Normalise data so nx renders cleanly even when fields are absent.
    // ------------------------------------------------------------
    for (var i = 0; i < data.nodes.length; i++) {
        var n = data.nodes[i];
        if (!("group"  in n)) n.group  = 'N/A';
        if (!("image"  in n)) n.image  = 'N/A';
        if (!("labels" in n) || n.labels === null) n.labels = {};
    }
    for (var i = 0; i < data.links.length; i++) {
        var l = data.links[i];
        if (!("labels" in l) || l.labels === null) l.labels = {};
        if (!("ipv4"   in l) || l.ipv4   === null) l.ipv4   = [];
        if (!("ipv6"   in l) || l.ipv6   === null) l.ipv6   = [];
        if (!("source_ipv4" in l) || l.source_ipv4 === null) l.source_ipv4 = [];
        if (!("source_ipv6" in l) || l.source_ipv6 === null) l.source_ipv6 = [];
        if (!("target_ipv4" in l) || l.target_ipv4 === null) l.target_ipv4 = [];
        if (!("target_ipv6" in l) || l.target_ipv6 === null) l.target_ipv6 = [];
    }

    // ------------------------------------------------------------
    // Index nodes by short name for cross-lookups during classification.
    // ------------------------------------------------------------
    var nodesByName = {};
    for (var i = 0; i < data.nodes.length; i++) {
        nodesByName[data.nodes[i].name] = data.nodes[i];
    }

    // ------------------------------------------------------------
    // Classify each link from the endpoints' labels (role, asn).
    // Heuristics aim at the rack-mvp topology but degrade gracefully:
    // when no role labels are set we fall back to 'generic'.
    // ------------------------------------------------------------
    var LINK_KIND_META = {
        'interior-unnumbered': { label: 'Interior (unnumbered)',  colour: '#60a5fa' },
        'interior-peer-link':  { label: 'Peer link',              colour: '#2563eb' },
        'ibgp-unnumbered':     { label: 'iBGP (unnumbered)',      colour: '#16a34a' },
        'cilium-leg':          { label: 'Cilium leg',             colour: '#14b8a6' },
        'transit-ebgp':        { label: 'Transit eBGP (numbered)',colour: '#f97316' },
        'saas-direct-ebgp':    { label: 'SaaS direct eBGP',       colour: '#a855f7' },
        'external-numbered':   { label: 'External (numbered)',    colour: '#fb923c' },
        'mgmt':                { label: 'Management',             colour: '#94a3b8' },
        'generic':             { label: 'Generic / other',        colour: '#cbd5e1' },
    };

    function classifyLink(link) {
        // Explicit override via link label: `labels: { kind: foo }`
        if (link.labels && link.labels.kind && LINK_KIND_META[link.labels.kind]) {
            return link.labels.kind;
        }

        var s = nodesByName[link.source]   || { labels: {} };
        var t = nodesByName[link.target]   || { labels: {} };
        var sr = (s.labels.role || '').toLowerCase();
        var tr = (t.labels.role || '').toLowerCase();
        var sa = s.labels.asn || null;
        var ta = t.labels.asn || null;

        // RPKI validators are out-of-band — they appear only on the mgmt net.
        if (sr === 'rpki-cache' || tr === 'rpki-cache') return 'mgmt';

        // Same ASN across the link → iBGP/intra-AS.
        if (sa && ta && sa === ta) return 'ibgp-unnumbered';

        // Arista ↔ Arista peer link.
        if (sr === 'arista-core' && tr === 'arista-core') return 'interior-peer-link';

        // Arista ↔ VyOS edge (interior fabric, unnumbered).
        if ((sr === 'arista-core' && tr === 'vyos-edge') ||
            (sr === 'vyos-edge'   && tr === 'arista-core')) return 'interior-unnumbered';

        // Switch ↔ Cilium leg.
        if ((sr === 'arista-core' && tr === 'cilium-sim') ||
            (sr === 'cilium-sim'  && tr === 'arista-core')) return 'cilium-leg';

        // SaaS direct peering ↔ switches.
        if (sr === 'saas-direct-peer' || tr === 'saas-direct-peer') return 'saas-direct-ebgp';

        // Transit ↔ edge.
        if (sr === 'transit' || tr === 'transit') return 'transit-ebgp';

        // Numbered hint — either link-level v4/v6 or mined per-endpoint addrs.
        var hasNumbered = (link.ipv4 && link.ipv4.length) || (link.ipv6 && link.ipv6.length) ||
                          (link.source_ipv4 && link.source_ipv4.length) || (link.source_ipv6 && link.source_ipv6.length) ||
                          (link.target_ipv4 && link.target_ipv4.length) || (link.target_ipv6 && link.target_ipv6.length);
        if (hasNumbered) return 'external-numbered';

        return 'generic';
    }

    for (var i = 0; i < data.links.length; i++) {
        data.links[i]._kind   = classifyLink(data.links[i]);
        data.links[i]._colour = LINK_KIND_META[data.links[i]._kind].colour;
    }

    // ------------------------------------------------------------
    // UI state — toggles, group filter.
    // ------------------------------------------------------------
    var state = {
        showAsn:           true,
        showRole:          true,
        showMgmt:          true,
        showExtras:        false,
        colourLinks:       true,
        showEndpoints:     true,
        highlightNumbered: false,
        groups:            {},   // populated below; key=groupName, val=bool
    };

    var groupList = [];
    var groupSeen = {};
    for (var i = 0; i < data.nodes.length; i++) {
        var g = data.nodes[i].group || 'N/A';
        if (!groupSeen[g]) {
            groupSeen[g] = true;
            groupList.push(g);
            state.groups[g] = true;
        }
    }

    // ------------------------------------------------------------
    // Filter helpers — return the (filtered) nodes + links nx should render.
    // ------------------------------------------------------------
    function visibleNodes() {
        var out = [];
        for (var i = 0; i < data.nodes.length; i++) {
            if (state.groups[data.nodes[i].group] !== false) out.push(data.nodes[i]);
        }
        return out;
    }
    function visibleLinks() {
        var nodeNames = {};
        var vn = visibleNodes();
        for (var i = 0; i < vn.length; i++) nodeNames[vn[i].name] = true;
        var out = [];
        for (var i = 0; i < data.links.length; i++) {
            var l = data.links[i];
            if (nodeNames[l.source] && nodeNames[l.target]) out.push(l);
        }
        return out;
    }

    function currentData() {
        return { nodes: visibleNodes(), links: visibleLinks() };
    }

    // ------------------------------------------------------------
    // Custom link visual: keeps the source/target interface badges from
    // the original template, but adds toggleable visibility + colour by kind.
    // ------------------------------------------------------------
    nx.define('CustomLinkLabel', nx.graphic.Topology.Link, {
        properties: {
            sourcelabel: 'null',
            targetlabel: 'null',
        },
        view: function (view) {
            view.content.push(
                {
                    name: 'sourceBadge', type: 'nx.graphic.Group',
                    content: [
                        { name: 'sourceBg',   type: 'nx.graphic.Rect', props: { 'class': 'link-set-circle', height: 1 } },
                        { name: 'sourceText', type: 'nx.graphic.Text', props: { 'class': 'link-set-text',   y: 1 } }
                    ],
                    props: { 'alignment-baseline': 'after-edge' }
                },
                {
                    name: 'targetBadge', type: 'nx.graphic.Group',
                    content: [
                        { name: 'targetBg',   type: 'nx.graphic.Rect', props: { 'class': 'link-set-circle', height: 1 } },
                        { name: 'targetText', type: 'nx.graphic.Text', props: { 'class': 'link-set-text',   y: 1 } }
                    ],
                    props: { 'alignment-baseline': 'after-edge' }
                }
            );
            return view;
        },
        methods: {
            init: function (args) { this.inherited(args); this.topology().fit(); },
            'setModel': function (model) { this.inherited(model); },
            calculateLabelPosition: function (percentDistance) {
                var l = this.line();
                var n = this.line().normal().multiply(this.getOffset() * 3);
                var cp = this.line().center().add(n);
                var bezierPoints = [
                    [l.start.x, l.start.y],
                    [cp.x, cp.y],
                    [cp.x, cp.y],
                    [l.end.x, l.end.y],
                ];
                var bzLength = nx.geometry.BezierCurve.getLength(bezierPoints);
                return nx.geometry.BezierCurve.positionAlongCurve(bezierPoints, bzLength * percentDistance);
            },
            update: function () {
                this.inherited();
                var line = this.line();
                var stageScale = this.stageScale();
                line = line.pad(50 * stageScale, 50 * stageScale);

                if (this.sourcelabel()) {
                    var sb = this.view('sourceBadge'), st = this.view('sourceText'), sg = this.view('sourceBg');
                    st.sets({ text: this.sourcelabel() });
                    var b = st.getBound();
                    sg.sets({ width: b.width, visible: true });
                    sg.setTransform(b.width / -2);
                    var p = this.calculateLabelPosition(0.1);
                    sb.set('transform', 'translate(' + p[0] + ',' + p[1] + ')' + (stageScale ? ' scale (' + stageScale + ') ' : ''));
                }
                if (this.targetlabel()) {
                    var tb = this.view('targetBadge'), tt = this.view('targetText'), tg = this.view('targetBg');
                    tt.sets({ text: this.targetlabel() });
                    var b = tt.getBound();
                    tg.sets({ width: b.width, visible: true });
                    tg.setTransform(b.width / -2);
                    var p = this.calculateLabelPosition(0.9);
                    tb.set('transform', 'translate(' + p[0] + ',' + p[1] + ')' + (stageScale ? ' scale (' + stageScale + ') ' : ''));
                }
                // Endpoint label visibility honours the toggle.
                var ev = state.showEndpoints;
                this.view('sourceBadge').visible(ev);
                this.view('sourceBg').visible(ev);
                this.view('sourceText').visible(ev);
                this.view('targetBadge').visible(ev);
                this.view('targetBg').visible(ev);
                this.view('targetText').visible(ev);
            }
        }
    });

    // ------------------------------------------------------------
    // Custom node tooltip — surfaces labels (asn, role, …) gated by toggles.
    // ------------------------------------------------------------
    function tooltipRow(label, valueKey) {
        return {
            tag: 'div', props: { 'class': 'flex justify-between gap-3 text-xs leading-5' },
            content: [
                { tag: 'span', content: label,    props: { 'class': 'font-semibold text-slate-600' } },
                { tag: 'span', content: valueKey, props: { 'class': 'font-normal   text-slate-800 text-right' } },
            ],
        };
    }

    nx.define('CustomNodeTooltip', nx.ui.Component, {
        properties: { node: {}, topology: {} },
        view: {
            tag: 'div',
            props: { 'class': 'bg-white text-sm whitespace-nowrap px-3 py-2 rounded shadow border border-slate-200' },
            content: [
                { tag: 'div', content: '{#node.model.name}',
                  props: { 'class': 'font-bold text-slate-900 text-center uppercase border-b border-slate-200 pb-1 mb-2' } },
                { tag: 'div', props: { 'class': 'flex flex-col gap-1 min-w-[14rem]' },
                  content: [
                    tooltipRow('Kind',  '{#node.model.kind}'),
                    tooltipRow('Group', '{#node.model.group}'),
                    tooltipRow('Image', '{#node.model.image}'),
                    tooltipRow('State', '{#node.model.state}'),
                    // The rows below stay in the DOM but get hidden/shown via CSS
                    // applied after-the-fact by applyTooltipVisibility().
                    { tag: 'div', props: { 'class': 'tt-mgmt flex justify-between gap-3 text-xs leading-5' },
                      content: [
                        { tag: 'span', content: 'IPv4',  props: { 'class': 'font-semibold text-slate-600' } },
                        { tag: 'span', content: '{#node.model.ipv4_address}', props: { 'class': 'font-normal text-slate-800 text-right' } },
                      ] },
                    { tag: 'div', props: { 'class': 'tt-mgmt flex justify-between gap-3 text-xs leading-5' },
                      content: [
                        { tag: 'span', content: 'IPv6',  props: { 'class': 'font-semibold text-slate-600' } },
                        { tag: 'span', content: '{#node.model.ipv6_address}', props: { 'class': 'font-normal text-slate-800 text-right' } },
                      ] },
                    { tag: 'div', props: { 'class': 'tt-asn flex justify-between gap-3 text-xs leading-5' },
                      content: [
                        { tag: 'span', content: 'ASN', props: { 'class': 'font-semibold text-slate-600' } },
                        { tag: 'span', content: '{#node.model.labels.asn}', props: { 'class': 'font-normal text-slate-800 text-right' } },
                      ] },
                    { tag: 'div', props: { 'class': 'tt-role flex justify-between gap-3 text-xs leading-5' },
                      content: [
                        { tag: 'span', content: 'Role', props: { 'class': 'font-semibold text-slate-600' } },
                        { tag: 'span', content: '{#node.model.labels.role}', props: { 'class': 'font-normal text-slate-800 text-right' } },
                      ] },
                    { tag: 'div', props: { 'class': 'tt-role flex justify-between gap-3 text-xs leading-5' },
                      content: [
                        { tag: 'span', content: 'topoViewer', props: { 'class': 'font-semibold text-slate-600' } },
                        { tag: 'span', content: '{#node.model.labels.topoViewer-role}', props: { 'class': 'font-normal text-slate-800 text-right' } },
                      ] },
                    { tag: 'div', props: { 'class': 'tt-extras flex justify-between gap-3 text-xs leading-5' },
                      content: [
                        { tag: 'span', content: 'paired-with', props: { 'class': 'font-semibold text-slate-600' } },
                        { tag: 'span', content: '{#node.model.labels.paired-with}', props: { 'class': 'font-normal text-slate-800 text-right' } },
                      ] },
                    { tag: 'div', props: { 'class': 'tt-extras flex justify-between gap-3 text-xs leading-5' },
                      content: [
                        { tag: 'span', content: 'lo v4', props: { 'class': 'font-semibold text-slate-600' } },
                        { tag: 'span', content: '{#node.model.loopbacks_ipv4}', props: { 'class': 'font-normal text-slate-800 text-right' } },
                      ] },
                    { tag: 'div', props: { 'class': 'tt-extras flex justify-between gap-3 text-xs leading-5' },
                      content: [
                        { tag: 'span', content: 'lo v6', props: { 'class': 'font-semibold text-slate-600' } },
                        { tag: 'span', content: '{#node.model.loopbacks_ipv6}', props: { 'class': 'font-normal text-slate-800 text-right' } },
                      ] },
                  ] },
            ],
        },
    });

    // ------------------------------------------------------------
    // Topology instance.
    // ------------------------------------------------------------
    var defaultIconType = 'router';

    var topo = new nx.graphic.Topology({
        showIcon: true,
        adaptive: true,
        nodeConfig: {
            label: 'model.name',
            iconType: function (model) {
                var g = model._data.group;
                return (!g || g === 'N/A') ? defaultIconType : g;
            },
        },
        linkConfig: {
            linkType: 'curve',
            width: 2,
            sourcelabel: 'model.source_endpoint',
            targetlabel: 'model.target_endpoint',
            color: function (model) {
                if (!state.colourLinks) return '#DBEAFE';
                return model._data._colour || '#cbd5e1';
            },
        },
        identityKey: 'name',
        dataProcessor: 'force',
        layoutConfig: {
            sortOrder: ['10', '9', 'superspine', '8', 'dc-gw', '7', '6', 'spine', '5', '4', 'leaf', 'border-leaf', '3', 'server', '2', '1'],
        },
        enableSmartLabel: true,
        enableSmartNode: true,
        enableGradualScaling: true,
        autoLayout: true,
        linkInstanceClass: 'CustomLinkLabel',
        supportMultipleLink: true,
        tooltipManagerConfig: { nodeTooltipContentClass: 'CustomNodeTooltip' },
    });

    var activeLayout = '';

    topo.on('ready', function () {
        topo.data(currentData());
        applyTooltipVisibility();
        applyLinkStyles();
        topo.on('clickLink', onLinkClick);
    });

    // ------------------------------------------------------------
    // Link click → detail panel.
    // ------------------------------------------------------------
    function onLinkClick(_sender, evt) {
        // nx delivers either the link view or the link model — be defensive.
        var model = (evt && (evt.model ? evt.model() : evt)) || evt;
        if (!model || typeof model.get !== 'function') return;
        var raw = model.getData ? model.getData() : null;
        // Find the original link record (keeps _kind we computed earlier).
        var src = model.get('source'), tgt = model.get('target'),
            sep = model.get('source_endpoint'), tep = model.get('target_endpoint');
        var lk = null;
        for (var i = 0; i < data.links.length; i++) {
            var L = data.links[i];
            if (L.source === src && L.target === tgt && L.source_endpoint === sep && L.target_endpoint === tep) { lk = L; break; }
        }
        if (!lk) return;
        renderDetail(lk);
    }

    function renderDetail(lk) {
        var sNode = nodesByName[lk.source] || { labels: {} };
        var tNode = nodesByName[lk.target] || { labels: {} };
        var kind  = LINK_KIND_META[lk._kind] || LINK_KIND_META.generic;
        var html  = '';

        document.getElementById('clab-detail-title').textContent =
            (lk.source + ':' + lk.source_endpoint) + '  ⇄  ' + (lk.target + ':' + lk.target_endpoint);

        html += '<div style="margin-bottom: 10px;">';
        html += '  <span class="clab-badge kind" style="background:' + kind.colour + '20; color:' + kind.colour + ';">' + escapeHTML(kind.label) + '</span>';
        html += '</div>';

        var rows = [];
        rows.push(['Source',        sNode.name + ' (' + (sNode.labels.role || sNode.kind || '?') + ')']);
        rows.push(['Source iface',  lk.source_endpoint || '—']);
        rows.push(['Target',        tNode.name + ' (' + (tNode.labels.role || tNode.kind || '?') + ')']);
        rows.push(['Target iface',  lk.target_endpoint || '—']);
        if (sNode.labels.asn || tNode.labels.asn) {
            rows.push(['ASN pair',  (sNode.labels.asn || '—') + ' ⇄ ' + (tNode.labels.asn || '—')]);
        }
        if (lk.mtu)                    rows.push(['MTU',  String(lk.mtu)]);
        if (lk.ipv4 && lk.ipv4.length) rows.push(['Link IPv4', lk.ipv4.join(', ')]);
        if (lk.ipv6 && lk.ipv6.length) rows.push(['Link IPv6', lk.ipv6.join(', ')]);
        if (lk.source_ipv4.length)     rows.push(['Source IPv4', lk.source_ipv4.join(', ')]);
        if (lk.source_ipv6.length)     rows.push(['Source IPv6', lk.source_ipv6.join(', ')]);
        if (lk.target_ipv4.length)     rows.push(['Target IPv4', lk.target_ipv4.join(', ')]);
        if (lk.target_ipv6.length)     rows.push(['Target IPv6', lk.target_ipv6.join(', ')]);
        // Loopbacks of the endpoints — handy BGP router-id context.
        if (sNode.loopbacks_ipv4 && sNode.loopbacks_ipv4.length) rows.push(['Source loopback v4', sNode.loopbacks_ipv4.join(', ')]);
        if (sNode.loopbacks_ipv6 && sNode.loopbacks_ipv6.length) rows.push(['Source loopback v6', sNode.loopbacks_ipv6.join(', ')]);
        if (tNode.loopbacks_ipv4 && tNode.loopbacks_ipv4.length) rows.push(['Target loopback v4', tNode.loopbacks_ipv4.join(', ')]);
        if (tNode.loopbacks_ipv6 && tNode.loopbacks_ipv6.length) rows.push(['Target loopback v6', tNode.loopbacks_ipv6.join(', ')]);

        html += '<dl class="clab-kv">';
        for (var i = 0; i < rows.length; i++) {
            html += '<dt>' + escapeHTML(rows[i][0]) + '</dt><dd>' + escapeHTML(rows[i][1]) + '</dd>';
        }
        html += '</dl>';

        // Link-level labels (user-defined in the YAML under links: - labels:).
        var lkeys = Object.keys(lk.labels || {});
        if (lkeys.length) {
            html += '<div class="clab-section-divider"></div>';
            html += '<h3 style="font-size:0.7rem;text-transform:uppercase;letter-spacing:0.08em;color:#64748b;margin:0 0 6px 0;">Link labels</h3>';
            html += '<dl class="clab-kv">';
            for (var i = 0; i < lkeys.length; i++) {
                html += '<dt>' + escapeHTML(lkeys[i]) + '</dt><dd>' + escapeHTML(String(lk.labels[lkeys[i]])) + '</dd>';
            }
            html += '</dl>';
        }

        // Overlay enrichment — render whatever keys the JSON has, flattening
        // one level of nested objects so { "bgp": { "peerGroup": "..." } } is
        // readable. Arrays are joined with commas.
        var ov = overlayForLink(lk);
        if (ov && typeof ov === 'object') {
            html += '<div class="clab-section-divider"></div>';
            html += '<h3 style="font-size:0.7rem;text-transform:uppercase;letter-spacing:0.08em;color:#64748b;margin:0 0 6px 0;">Overlay</h3>';
            html += '<dl class="clab-kv">';
            Object.keys(ov).forEach(function (k) {
                var v = ov[k];
                if (v && typeof v === 'object' && !Array.isArray(v)) {
                    Object.keys(v).forEach(function (kk) {
                        var vv = v[kk];
                        if (Array.isArray(vv)) vv = vv.join(', ');
                        html += '<dt>' + escapeHTML(k + '.' + kk) + '</dt><dd>' + escapeHTML(String(vv)) + '</dd>';
                    });
                } else {
                    if (Array.isArray(v)) v = v.join(', ');
                    html += '<dt>' + escapeHTML(k) + '</dt><dd>' + escapeHTML(String(v)) + '</dd>';
                }
            });
            html += '</dl>';
        }

        // Surface relevant endpoint-node labels too (helpful BGP context).
        var ctx = [];
        ['role', 'topoViewer-role', 'paired-with'].forEach(function (k) {
            if (sNode.labels[k]) ctx.push(['source ' + k, sNode.labels[k]]);
            if (tNode.labels[k]) ctx.push(['target ' + k, tNode.labels[k]]);
        });
        if (ctx.length) {
            html += '<div class="clab-section-divider"></div>';
            html += '<h3 style="font-size:0.7rem;text-transform:uppercase;letter-spacing:0.08em;color:#64748b;margin:0 0 6px 0;">Endpoint context</h3>';
            html += '<dl class="clab-kv">';
            for (var i = 0; i < ctx.length; i++) {
                html += '<dt>' + escapeHTML(ctx[i][0]) + '</dt><dd>' + escapeHTML(ctx[i][1]) + '</dd>';
            }
            html += '</dl>';
        }

        document.getElementById('clab-detail-body').innerHTML = html;
        document.getElementById('clab-shell').classList.add('detail-open');
    }

    function closeDetail() {
        document.getElementById('clab-shell').classList.remove('detail-open');
    }
    window.closeDetail = closeDetail;

    function escapeHTML(s) {
        return String(s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    // ------------------------------------------------------------
    // Toggle wiring + sidebar legend / group filter render.
    // ------------------------------------------------------------
    function renderLegend() {
        var c = document.getElementById('kind-legend');
        var html = '';
        Object.keys(LINK_KIND_META).forEach(function (k) {
            var m = LINK_KIND_META[k];
            html += '<div class="clab-toggle" style="cursor: default;">'
                  + '<span class="swatch" style="background:' + m.colour + '"></span>'
                  + '<label style="cursor:default;">' + m.label + '</label>'
                  + '</div>';
        });
        // Append the heading we cleared by setting innerHTML.
        c.innerHTML = '<h3>Link categories</h3>' + html;
    }

    function renderGroupFilter() {
        var c = document.getElementById('group-filter');
        var html = '';
        for (var i = 0; i < groupList.length; i++) {
            var g = groupList[i];
            html += '<div class="clab-toggle">'
                  + '<input type="checkbox" id="grp-' + i + '" data-group="' + escapeHTML(g) + '" '
                  +   (state.groups[g] ? 'checked' : '') + '>'
                  + '<label for="grp-' + i + '">' + escapeHTML(g) + '</label>'
                  + '</div>';
        }
        c.innerHTML = '<h3>Groups</h3>' + html;
        var inputs = c.querySelectorAll('input[type=checkbox]');
        for (var j = 0; j < inputs.length; j++) {
            inputs[j].addEventListener('change', function (e) {
                state.groups[e.target.getAttribute('data-group')] = e.target.checked;
                topo.data(currentData());
                // Re-bind link click after data reset (nx instances are recreated).
                topo.on('clickLink', onLinkClick);
                applyLinkStyles();
            });
        }
    }

    function applyTooltipVisibility() {
        var css = ''
            + '.tt-asn   { display:' + (state.showAsn    ? 'flex' : 'none') + '; }'
            + '.tt-role  { display:' + (state.showRole   ? 'flex' : 'none') + '; }'
            + '.tt-mgmt  { display:' + (state.showMgmt   ? 'flex' : 'none') + '; }'
            + '.tt-extras{ display:' + (state.showExtras ? 'flex' : 'none') + '; }';
        var tag = document.getElementById('clab-tt-style');
        if (!tag) {
            tag = document.createElement('style');
            tag.id = 'clab-tt-style';
            document.head.appendChild(tag);
        }
        tag.textContent = css;
    }

    function applyLinkStyles() {
        // Force nx to re-evaluate colour callback by setting linkConfig.
        topo.linkConfig({
            linkType: 'curve',
            width: function (model) {
                if (state.highlightNumbered) {
                    var d = model._data || {};
                    var hasIP = (d.ipv4 && d.ipv4.length) || (d.ipv6 && d.ipv6.length);
                    return hasIP ? 4 : 1.5;
                }
                return 2;
            },
            sourcelabel: 'model.source_endpoint',
            targetlabel: 'model.target_endpoint',
            color: function (model) {
                if (!state.colourLinks) return '#DBEAFE';
                return model._data._colour || '#cbd5e1';
            },
        });
    }

    function wireToggles() {
        var bind = function (id, key, after) {
            var el = document.getElementById(id);
            if (!el) return;
            el.addEventListener('change', function () {
                state[key] = el.checked;
                if (after) after();
            });
        };
        bind('opt-asn',           'showAsn',           applyTooltipVisibility);
        bind('opt-role',          'showRole',          applyTooltipVisibility);
        bind('opt-mgmt',          'showMgmt',          applyTooltipVisibility);
        bind('opt-loopbacks',     'showExtras',        applyTooltipVisibility);
        bind('opt-link-colour',   'colourLinks',       applyLinkStyles);
        bind('opt-link-endpoints','showEndpoints',     function(){ topo.data(currentData()); topo.on('clickLink', onLinkClick); applyLinkStyles(); });
        bind('opt-link-ip',       'highlightNumbered', applyLinkStyles);
    }

    // ------------------------------------------------------------
    // Layout controls.
    // ------------------------------------------------------------
    function setLayoutBtn(active) {
        ['h-btn', 'v-btn', 'auto-btn'].forEach(function (id) {
            var b = document.getElementById(id);
            if (!b) return;
            b.classList.toggle('active', id === active);
        });
    }
    window.horizontal = function () {
        if (activeLayout === 'horizontal') return;
        setLayoutBtn('h-btn'); activeLayout = 'horizontal';
        var layout = topo.getLayout('hierarchicalLayout');
        layout.direction('horizontal');
        layout.levelBy(function (_node, model) { return model.get('group'); });
        topo.activateLayout('hierarchicalLayout');
    };
    window.vertical = function () {
        if (activeLayout === 'vertical') return;
        setLayoutBtn('v-btn'); activeLayout = 'vertical';
        var layout = topo.getLayout('hierarchicalLayout');
        layout.direction('vertical');
        layout.levelBy(function (_node, model) { return model.get('group'); });
        topo.activateLayout('hierarchicalLayout');
    };
    window.autoLayout = function () {
        if (activeLayout === 'auto') return;
        setLayoutBtn('auto-btn'); activeLayout = 'auto';
        topo.activateLayout('forceLayout');
    };

    // ------------------------------------------------------------
    // Boot.
    // ------------------------------------------------------------
    renderLegend();
    renderGroupFilter();
    wireToggles();

    window.onresize = function () { topo.adaptToContainer(); };

    var app = new nx.ui.Application();
    app.container(document.getElementById('clab-topology'));
    topo.attach(app);

})(nx);
