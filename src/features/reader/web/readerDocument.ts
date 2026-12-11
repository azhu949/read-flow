/**
 * WebView 正文文档。
 *
 * 分页交给浏览器的 CSS 多栏排版：容器高度等于可视高度，列宽等于可视宽度，
 * 内容按列自动流动，不会出现半行或页面底部被裁。
 *
 * 结构：
 * - #base / #leaf 是固定的裁剪窗口；
 * - #track / #leafTrack 是按列横向排开的长卷，翻页只移动它们；
 * - 段评是行内元素，占用真实宽度，行末放不下时自然换行。
 *
 * 三种模式：
 * - slide：长卷整体平移，当前页与目标页同时移动；
 * - cover：底层长卷停在目标页，上层只显示当前页并跟手移出；
 * - simulation：暂时复用 cover，后续替换为分片卷曲。
 */
export const READER_DOCUMENT = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<style>
:root {
  --bg: #f7f1e3;
  --text: #2b2b2b;
  --muted: #8a8a8a;
  --shadow: #000000;
  --font-family: -apple-system, "PingFang SC", "Noto Sans CJK SC", sans-serif;
  --font-size: 18px;
  --line-height: 29px;
  --pad-x: 20px;
  --para-gap: 12px;
  --page-width: 100vw;
}
* {
  box-sizing: border-box;
  -webkit-tap-highlight-color: transparent;
}
html, body {
  margin: 0;
  padding: 0;
  height: 100%;
  overflow: hidden;
  background: var(--bg);
}
body {
  -webkit-user-select: none;
  user-select: none;
  -webkit-text-size-adjust: 100%;
}
#stage {
  position: absolute;
  left: 0;
  top: 0;
  right: 0;
  bottom: 0;
  overflow: hidden;
  background: var(--bg);
  touch-action: none;
}
#base, #leaf {
  position: absolute;
  left: 0;
  top: 0;
  right: 0;
  bottom: 0;
  overflow: hidden;
}
#base {
  z-index: 1;
}
#leaf {
  display: none;
  z-index: 2;
  background: var(--bg);
}
#track, #leafTrack {
  height: 100%;
  -webkit-column-width: var(--page-width);
  column-width: var(--page-width);
  -webkit-column-gap: 0;
  column-gap: 0;
  -webkit-column-fill: auto;
  column-fill: auto;
  will-change: transform;
}
.chapter-title {
  margin: 0 var(--pad-x) calc(var(--para-gap) * 1.6);
  font-family: var(--font-family);
  font-size: calc(var(--font-size) * 1.22);
  line-height: 1.45;
  font-weight: 600;
  color: var(--text);
  break-inside: avoid;
  page-break-inside: avoid;
}
.para {
  margin: 0 var(--pad-x) var(--para-gap);
  font-family: var(--font-family);
  font-size: var(--font-size);
  line-height: var(--line-height);
  color: var(--text);
  text-align: justify;
  word-break: break-word;
  overflow-wrap: break-word;
  white-space: pre-wrap;
  orphans: 2;
  widows: 2;
}
.para-indent {
  text-indent: 2em;
}
.para-tts {
  background-color: rgba(255, 196, 0, 0.28);
  border-radius: 3px;
}
/* 正文搜索：当前命中段落整体高亮，不改动文本节点，避免影响字符定位 */
.para-search {
  background-color: rgba(64, 156, 255, 0.24);
  border-radius: 3px;
}
.bubble {
  display: inline-block;
  vertical-align: -0.18em;
  margin-left: 3px;
  height: 1.2em;
  line-height: 1;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  -webkit-user-select: none;
  user-select: none;
}
.bubble svg,
.bubble img {
  display: block;
  height: 1.2em;
  width: auto;
}
.bubble-label {
  display: inline-block;
  font-size: 0.66em;
  line-height: 1.2em;
  padding: 0 4px;
  border: 1px solid var(--muted);
  border-radius: 3px;
  color: var(--muted);
}
/* 本章说：书源标记为 FULL，独占整行、按正文宽度等比铺满 */
.bubble-full {
  display: block;
  width: 100%;
  height: auto;
  margin: 4px 0 0;
}
.bubble-full svg,
.bubble-full img {
  display: block;
  width: 100%;
  height: auto;
}
/* 滚动模式：整章单列纵向滚动，由 #stage 作为滚动容器 */
#stage.scroll-mode {
  overflow-x: hidden;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior: contain;
  touch-action: pan-y;
}
#stage.scroll-mode #base {
  position: static;
  height: auto;
  overflow: visible;
}
#stage.scroll-mode #track {
  height: auto;
  column-width: auto;
  -webkit-column-width: auto;
  column-count: 1;
  column-gap: 0;
  -webkit-column-gap: 0;
  column-fill: auto;
  -webkit-column-fill: auto;
  transform: none;
  padding-bottom: 36px;
  will-change: auto;
}
#stage.scroll-mode #leaf,
#stage.scroll-mode #turn {
  display: none;
}
.track-end {
  width: 1px;
  height: 1px;
}
#turn {
  position: absolute;
  left: 0;
  top: 0;
  right: 0;
  bottom: 0;
  overflow: hidden;
  display: none;
  z-index: 3;
  perspective: 1800px;
  -webkit-perspective: 1800px;
  perspective-origin: 50% 50%;
}
#turnPage {
  position: absolute;
  left: 0;
  top: 0;
  width: var(--page-width);
  height: 100%;
  overflow: hidden;
  transform-origin: left center;
  -webkit-transform-origin: left center;
  backface-visibility: visible;
  -webkit-backface-visibility: visible;
  background: var(--bg);
  will-change: transform;
}
#turnTrack {
  position: absolute;
  top: 0;
  left: 0;
  height: 100%;
  -webkit-column-width: var(--page-width);
  column-width: var(--page-width);
  -webkit-column-gap: 0;
  column-gap: 0;
  -webkit-column-fill: auto;
  column-fill: auto;
  filter: brightness(0.92);
  will-change: transform;
}
#turnShade {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 26px;
  opacity: 0;
  background: linear-gradient(to right, rgba(0, 0, 0, 0.34), rgba(0, 0, 0, 0));
  pointer-events: none;
  z-index: 4;
}
#leafShadow {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 30px;
  opacity: 0;
  pointer-events: none;
  z-index: 3;
}
</style>
</head>
<body>
<div id="stage">
  <div id="base"><div id="track"></div></div>
  <div id="leaf">
    <div id="leafTrack"></div>
    <div id="leafShadow"></div>
  </div>
  <div id="turn">
    <div id="turnPage"><div id="turnTrack"></div></div>
    <div id="turnShade"></div>
  </div>
</div>
<script>
(function () {
  'use strict';

  var SETTLE_MS = 210;
  var EASING = 'transform ' + SETTLE_MS + 'ms cubic-bezier(0.22, 0.61, 0.36, 1)';

  var stage = document.getElementById('stage');
  var base = document.getElementById('base');
  var leaf = document.getElementById('leaf');
  var track = document.getElementById('track');
  var leafTrack = document.getElementById('leafTrack');
  var leafShadow = document.getElementById('leafShadow');
  var turn = document.getElementById('turn');
  var turnPage = document.getElementById('turnPage');
  var turnTrack = document.getElementById('turnTrack');
  var turnShade = document.getElementById('turnShade');

  var state = {
    page: 0,
    total: 1,
    mode: 'slide',
    width: 1,
    textLength: 1,
    drag: 0,
    rawDrag: 0,
    startX: 0,
    startY: 0,
    startTime: 0,
    horizontal: false,
    moved: false,
    animating: false,
    ignoreTouch: false,
    layout: 'paged',
    scrollRatio: 0,
    pendingRatio: null,
    scrollScheduled: false,
    boundaryFired: false,
    edgeY: null,
    scrollStart: -1,
    ignoreScrollTouch: false,
    pinRatio: null,
    pinUntil: 0
  };

  // 本章搜索状态：matches 记录段落与段内偏移，index 指向当前命中
  var searchState = {
    query: '',
    matches: [],
    index: -1
  };
  var SEARCH_MAX_MATCHES = 600;
  var SEARCH_MAX_ITEMS = 100;
  var SEARCH_EXCERPT_RADIUS = 24;

  function buildSearchExcerpt(text, offset, length) {
    var start = Math.max(0, offset - SEARCH_EXCERPT_RADIUS);
    var end = Math.min(text.length, offset + length + SEARCH_EXCERPT_RADIUS);

    return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
  }

  function post(payload) {
    if (window.ReactNativeWebView) {
      window.ReactNativeWebView.postMessage(JSON.stringify(payload));
    }
  }

  function applyStyle(style) {
    var root = document.documentElement;
    root.style.setProperty('--bg', style.background);
    root.style.setProperty('--text', style.text);
    root.style.setProperty('--muted', style.mutedText);
    root.style.setProperty('--shadow', style.shadow);
    root.style.setProperty('--font-family', style.fontFamily);
    root.style.setProperty('--font-size', style.fontSize + 'px');
    root.style.setProperty('--line-height', style.lineHeight + 'px');
    root.style.setProperty('--pad-x', style.paddingHorizontal + 'px');
    root.style.setProperty('--para-gap', style.paragraphSpacing + 'px');
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  /** 段内二分查找：返回第一个落在指定页的字符偏移 */
  function firstCharOnPage(textNode, len, page, trackRect) {
    var range = document.createRange();
    var low = 0;
    var high = len;

    while (low < high) {
      var mid = Math.floor((low + high) / 2);
      range.setStart(textNode, mid);
      range.setEnd(textNode, Math.min(len, mid + 1));

      var rect = range.getBoundingClientRect();
      var column = Math.floor((rect.left - trackRect.left) / state.width);

      if (column >= page) {
        high = mid;
      } else {
        low = mid + 1;
      }
    }

    return low;
  }

  /**
   * 页首内容：找到第一个结束位置落在本页或本页之后的段落，
   * 返回段落下标和段内字符偏移。跨页段落会给出「本页剩余内容」的起点。
   */
  function pageStartInfo(page) {
    var nodes = track.querySelectorAll('.para[data-block-index]');
    var trackRect = track.getBoundingClientRect();
    var range = document.createRange();

    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      var textNode = node.querySelector('.para-text');
      var blockIndex = parseInt(node.getAttribute('data-block-index'), 10);

      if (!textNode || !textNode.firstChild || isNaN(blockIndex)) {
        continue;
      }

      var len = textNode.textContent ? textNode.textContent.length : 0;

      if (len === 0) {
        continue;
      }

      range.setStart(textNode.firstChild, Math.max(0, len - 1));
      range.setEnd(textNode.firstChild, len);

      var endRect = range.getBoundingClientRect();
      var endPage = Math.floor((endRect.left - trackRect.left) / state.width);

      if (endPage < page) {
        continue;
      }

      return {
        block: blockIndex,
        offset: Math.min(firstCharOnPage(textNode.firstChild, len, page, trackRect), len)
      };
    }

    return { block: -1, offset: 0 };
  }

  function measure() {
    state.width = Math.max(1, stage.clientWidth || window.innerWidth || 1);
    document.documentElement.style.setProperty('--page-width', state.width + 'px');
  }

  /**
   * 列数按内容末尾标记的实际位置计算。
   * 多栏容器的 scrollWidth 在部分 WebView 上不包含溢出列，
   * 用最后一个元素相对长卷左边缘的横向距离更可靠。
   */
  function measureColumns() {
    var ends = track.querySelectorAll('.track-end');
    var end = ends.length > 0 ? ends[ends.length - 1] : null;

    if (end) {
      var rect = end.getBoundingClientRect();
      var trackRect = track.getBoundingClientRect();
      var offsetX = rect.left - trackRect.left;
      return Math.max(1, Math.floor(offsetX / state.width) + 1);
    }

    return Math.max(1, Math.ceil(track.scrollWidth / state.width - 0.0005));
  }

  function isScrollLayout() {
    return state.layout === 'scroll';
  }

  function scrollMetrics() {
    var max = Math.max(0, stage.scrollHeight - stage.clientHeight);
    var top = stage.scrollTop;

    return {
      max: max,
      top: top,
      ratio: max > 0 ? clamp(top / max, 0, 1) : 0
    };
  }

  /** 滚动模式下视口顶部所在的段落，用于朗读起点 */
  function scrollStartInfo() {
    if (!isScrollLayout()) {
      return -1;
    }

    var nodes = track.querySelectorAll('.para[data-block-index]');
    var stageTop = stage.getBoundingClientRect().top;

    for (var i = 0; i < nodes.length; i++) {
      var rect = nodes[i].getBoundingClientRect();

      if (rect.bottom > stageTop + 1) {
        return parseInt(nodes[i].getAttribute('data-block-index'), 10);
      }
    }

    return -1;
  }

  function notifyScroll() {
    var metrics = scrollMetrics();
    state.scrollRatio = metrics.ratio;

    post({
      type: 'scroll',
      ratio: metrics.ratio,
      startBlock: state.scrollStart,
      atTop: metrics.top <= 1,
      atBottom: metrics.max > 0 && metrics.top >= metrics.max - 1
    });
  }

  var scrollStartTimer = null;

  /**
   * 视口顶部段落的计算要遍历所有段落，
   * 滚动结束后再算一次，避免长章节每一帧都做 DOM 测量。
   */
  function scheduleScrollStartInfo() {
    if (scrollStartTimer) {
      clearTimeout(scrollStartTimer);
    }

    scrollStartTimer = setTimeout(function () {
      scrollStartTimer = null;

      if (!isScrollLayout()) {
        return;
      }

      state.scrollStart = scrollStartInfo();
      notifyScroll();
    }, 160);
  }

  function scheduleScrollNotify() {
    if (state.scrollScheduled) {
      return;
    }

    state.scrollScheduled = true;
    requestAnimationFrame(function () {
      state.scrollScheduled = false;

      if (isScrollLayout()) {
        notifyScroll();
      }
    });
  }

  function scrollToRatio(ratio, animate) {
    var metrics = scrollMetrics();
    var top = clamp(ratio, 0, 1) * metrics.max;
    state.scrollRatio = clamp(ratio, 0, 1);

    if (animate && stage.scrollTo) {
      stage.scrollTo({ top: top, behavior: 'smooth' });
      return;
    }

    stage.scrollTop = top;
  }

  /** 切换分页 / 滚动两套布局，DOM 结构不变，只换 CSS 与滚动容器 */
  function applyLayout(layout) {
    state.layout = layout;
    state.pinRatio = null;
    stage.style.overflowY = '';
    stage.classList.toggle('scroll-mode', layout === 'scroll');

    if (layout === 'scroll') {
      track.style.transition = 'none';
      track.style.transform = 'none';
      leaf.style.display = 'none';
      hideTurn();
      state.page = 0;
      state.ignoreTouch = false;
      state.boundaryFired = false;
      return;
    }

    stage.scrollTop = 0;
    state.scrollRatio = 0;
  }

  function setShadow(direction, progress) {
    if (direction === 1) {
      leafShadow.style.left = 'auto';
      leafShadow.style.right = '0';
      leafShadow.style.background =
        'linear-gradient(to left, rgba(0,0,0,0.42), rgba(0,0,0,0))';
    } else {
      leafShadow.style.right = 'auto';
      leafShadow.style.left = '0';
      leafShadow.style.background =
        'linear-gradient(to right, rgba(0,0,0,0.42), rgba(0,0,0,0))';
    }
    leafShadow.style.opacity = String(clamp(progress, 0, 1) * 0.9);
  }

  function hideTurn() {
    turn.style.display = 'none';
    turnShade.style.opacity = '0';
    turnPage.style.transform = 'rotateY(0deg)';
  }

  /**
   * 仿真翻页的下一页：当前页绕左边缘做 0 到 180 度的透视翻转。
   * 90 度前看到正面，90 度后看到纸背的镜像，折线处叠一条阴影。
   */
  function updateTurn(progress) {
    var ratio = clamp(progress, 0, 1);
    var angle = 180 * ratio;

    turnTrack.style.transform =
      'translateX(' + (-state.page * state.width) + 'px)';
    turnPage.style.transform = 'rotateY(' + angle + 'deg)';
    turnShade.style.opacity = String(Math.sin(Math.PI * ratio) * 0.9);
  }

  /** 底层长卷停到指定页 */
  function placeBase(page, animate) {
    track.style.transition = animate ? EASING : 'none';
    track.style.transform = 'translate3d(' + (-page * state.width) + 'px, 0, 0)';
  }

  /** 上层长卷跟随拖动；offset 为 0 时正对当前页 */
  function placeLeaf(page, offset, animate) {
    leafTrack.style.transition = animate ? EASING : 'none';
    leafTrack.style.transform =
      'translate3d(' + (-page * state.width + offset) + 'px, 0, 0)';
  }

  /** 静止态：只显示当前页，上下两层完全对齐 */
  function settle(page) {
    state.page = clamp(page, 0, state.total - 1);
    state.drag = 0;
    state.animating = false;
    placeBase(state.page, false);
    placeLeaf(state.page, 0, false);
    leaf.style.display = 'none';
    leafShadow.style.opacity = '0';
    hideTurn();
  }

  function renderDuringDrag(offset) {
    if (state.mode === 'slide') {
      leaf.style.display = 'none';
      track.style.transition = 'none';
      track.style.transform =
        'translate3d(' + (-state.page * state.width + offset) + 'px, 0, 0)';
      return;
    }

    if (state.mode === 'simulation') {
      if (offset <= 0) {
        leaf.style.display = 'none';
        placeBase(clamp(state.page + 1, 0, state.total - 1), false);
        turn.style.display = 'block';
        updateTurn(Math.abs(offset) / state.width);
      } else {
        hideTurn();
        leaf.style.display = 'block';
        placeBase(state.page, false);
        placeLeaf(state.page, offset, false);
        setShadow(-1, Math.abs(offset) / state.width);
      }
      return;
    }

    var direction = offset <= 0 ? 1 : -1;
    var target = clamp(state.page + direction, 0, state.total - 1);

    leaf.style.display = 'block';
    placeBase(target, false);
    placeLeaf(state.page, offset, false);
    setShadow(direction, Math.abs(offset) / state.width);
  }

  function notifyPage(user) {
    var start = pageStartInfo(state.page);
    post({
      type: 'page',
      page: state.page,
      total: state.total,
      startBlock: start.block,
      startOffset: start.offset,
      user: user === true
    });
  }

  function animateTurn(direction) {
    state.animating = true;

    if (state.mode === 'slide') {
      var nextPage = state.page + direction;
      state.page = nextPage;
      placeBase(nextPage, true);
      window.setTimeout(function () {
        state.animating = false;
        notifyPage(true);
      }, SETTLE_MS + 10);
      return;
    }

    if (state.mode === 'simulation' && direction === 1) {
      var turnTarget = state.page + 1;
      var turnStart = 0;

      turn.style.display = 'block';
      placeBase(turnTarget, false);

      var turnFrame = function (now) {
        var t = Math.min(1, (now - turnStart) / SETTLE_MS);
        var eased = t * t * (3 - 2 * t);

        updateTurn(eased);

        if (t < 1) {
          requestAnimationFrame(turnFrame);
        } else {
          settle(turnTarget);
          notifyPage(true);
        }
      };

      requestAnimationFrame(function (now) {
        turnStart = now;
        turnFrame(now);
      });
      return;
    }

    var target = state.page + direction;
    var endOffset = direction === 1 ? -state.width : state.width;

    leaf.style.display = 'block';
    placeBase(target, false);
    placeLeaf(state.page, 0, false);
    setShadow(direction, 1);

    window.setTimeout(function () {
      // 触发过渡：上层长卷继续走完整页
      leafTrack.style.transition = EASING;
      leafTrack.style.transform =
        'translate3d(' + (-state.page * state.width + endOffset) + 'px, 0, 0)';
    }, 16);

    window.setTimeout(function () {
      settle(target);
      notifyPage(true);
    }, SETTLE_MS + 40);
  }

  function cancelTurn() {
    state.animating = true;

    if (state.mode === 'simulation') {
      settle(state.page);
      return;
    }

    if (state.mode === 'slide') {
      placeBase(state.page, true);
      window.setTimeout(function () {
        state.animating = false;
      }, SETTLE_MS + 10);
    } else {
      placeLeaf(state.page, 0, true);
      window.setTimeout(function () {
        settle(state.page);
      }, SETTLE_MS + 10);
    }

    state.drag = 0;
  }

  function finish(turn, direction) {
    if (state.animating) {
      return;
    }

    var target = state.page + direction;
    var canCommit = turn && target >= 0 && target < state.total;

    if (!canCommit) {
      cancelTurn();
      if (!turn) {
        post({ type: 'boundary', direction: direction });
      }
      return;
    }

    animateTurn(direction);
  }

  function goToPage(page, animate) {
    var target = clamp(page, 0, state.total - 1);

    if (animate && target !== state.page) {
      var direction = target > state.page ? 1 : -1;
      animateTurn(direction);
      return;
    }

    settle(target);
    notifyPage();
  }

  function clearSearchMarks() {
    var roots = [track, leafTrack, turnTrack];

    for (var i = 0; i < roots.length; i++) {
      var marked = roots[i].querySelectorAll('.para-search');

      for (var j = 0; j < marked.length; j++) {
        marked[j].classList.remove('para-search');
      }
    }
  }

  function applySearchMark(blockIndex) {
    clearSearchMarks();

    if (typeof blockIndex !== 'number' || blockIndex < 0) {
      return;
    }

    var roots = [track, leafTrack, turnTrack];

    for (var i = 0; i < roots.length; i++) {
      var target = roots[i].querySelector(
        '.para[data-block-index="' + blockIndex + '"] .para-text'
      );

      if (target) {
        target.classList.add('para-search');
      }
    }
  }

  /** 在正文中收集所有命中：记录段落、段内偏移与摘要，最多 SEARCH_MAX_MATCHES 条 */
  function collectSearchMatches(query) {
    var needle = query.toLowerCase();
    var matches = [];

    if (!needle) {
      return matches;
    }

    var nodes = track.querySelectorAll('.para[data-block-index] .para-text');

    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      var blockNode = node.parentNode;
      var blockIndex = parseInt(blockNode.getAttribute('data-block-index'), 10);

      if (isNaN(blockIndex)) {
        continue;
      }

      var text = node.textContent ? node.textContent : '';
      var haystack = text.toLowerCase();
      var from = 0;

      while (matches.length < SEARCH_MAX_MATCHES) {
        var position = haystack.indexOf(needle, from);

        if (position < 0) {
          break;
        }

        matches.push({
          block: blockIndex,
          offset: position,
          excerpt: buildSearchExcerpt(text, position, needle.length)
        });
        from = position + Math.max(1, needle.length);
      }

      if (matches.length >= SEARCH_MAX_MATCHES) {
        break;
      }
    }

    return matches;
  }

  function postSearchResult() {
    var current = searchState.index >= 0 ? searchState.matches[searchState.index] : null;
    var items = [];

    for (var i = 0; i < searchState.matches.length && i < SEARCH_MAX_ITEMS; i++) {
      var match = searchState.matches[i];

      items.push({
        block: match.block,
        offset: match.offset,
        excerpt: match.excerpt
      });
    }

    post({
      type: 'search',
      query: searchState.query,
      total: searchState.matches.length,
      index: searchState.index,
      block: current ? current.block : -1,
      offset: current ? current.offset : 0,
      items: items
    });
  }

  function goToSearchIndex(index) {
    var total = searchState.matches.length;

    if (total === 0) {
      searchState.index = -1;
      applySearchMark(-1);
      postSearchResult();
      return;
    }

    searchState.index = ((index % total) + total) % total;

    var match = searchState.matches[searchState.index];

    applySearchMark(match.block);

    if (window.__reader && window.__reader.goToParagraph) {
      window.__reader.goToParagraph(match.block, match.offset);
    }

    postSearchResult();
  }

  function layout(keepPage) {
    measure();

    if (isScrollLayout()) {
      state.total = 1;
      state.page = 0;
      state.animating = false;

      var targetRatio =
        typeof state.pendingRatio === 'number'
          ? state.pendingRatio
          : keepPage
            ? state.scrollRatio
            : 0;

      state.pendingRatio = null;

      if (keepPage) {
        scrollToRatio(targetRatio, false);
      } else {
        // 新正文刚注入：上一章的惯性滚动还在原生滚动层里，
        // 先隐藏滚动一帧停住它，恢复后再定位；
        // 之后几百毫秒内由 scroll 监听把位置钉在目标上，直到用户触摸
        state.pinRatio = targetRatio;
        state.pinUntil = Date.now() + 600;
        stage.style.overflowY = 'hidden';

        requestAnimationFrame(function () {
          stage.style.overflowY = '';
          scrollToRatio(targetRatio, false);
        });
      }

      state.scrollStart = scrollStartInfo();
      notifyScroll();

      post({
        type: 'layout',
        total: 1,
        page: 0,
        startBlock: state.scrollStart,
        startOffset: 0
      });
      return;
    }

    var width = Math.max(measureColumns() * state.width, track.scrollWidth, state.width);
    state.total = Math.max(1, Math.round(width / state.width));
    state.page = keepPage ? clamp(state.page, 0, state.total - 1) : 0;

    settle(state.page);

    var pageStart = pageStartInfo(state.page);
    post({
      type: 'layout',
      total: state.total,
      page: state.page,
      startBlock: pageStart.block,
      startOffset: pageStart.offset
    });
  }

  function onTouchStart(event) {
    if (event.touches.length !== 1) {
      return;
    }

    state.startX = event.touches[0].clientX;
    state.startY = event.touches[0].clientY;
    state.startTime = Date.now();
    state.horizontal = false;
    state.moved = false;
    state.drag = 0;
    state.rawDrag = 0;

    if (isScrollLayout()) {
      state.boundaryFired = false;
      state.edgeY = null;
      state.ignoreScrollTouch = false;
      // 用户主动开始滚动后不再钉住换章时的位置
      state.pinRatio = null;
      return;
    }

    if (state.animating) {
      state.ignoreTouch = true;
      return;
    }

    state.ignoreTouch = false;
  }

  function onTouchMove(event) {
    if (event.touches.length !== 1) {
      return;
    }

    var dx = event.touches[0].clientX - state.startX;
    var dy = event.touches[0].clientY - state.startY;

    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
      state.moved = true;
    }

    // 滚动模式：原生滚动交给浏览器，只在顶/底继续拖动时切章
    if (isScrollLayout()) {
      // 切章后手指还没抬起时忽略后续拖动，避免连续触发边界
      if (state.ignoreScrollTouch || state.boundaryFired) {
        return;
      }

      var point = event.touches[0];
      var metrics = scrollMetrics();

      if (metrics.top <= 1) {
        if (state.edgeY === null) {
          state.edgeY = point.clientY;
        } else if (point.clientY - state.edgeY > 60) {
          state.boundaryFired = true;
          event.preventDefault();
          post({ type: 'boundary', direction: -1 });
        }
        return;
      }

      if (metrics.max > 0 && metrics.top >= metrics.max - 1) {
        if (state.edgeY === null) {
          state.edgeY = point.clientY;
        } else if (state.edgeY - point.clientY > 60) {
          state.boundaryFired = true;
          event.preventDefault();
          post({ type: 'boundary', direction: 1 });
        }
        return;
      }

      state.edgeY = null;
      return;
    }

    if (!state.horizontal) {
      if (Math.abs(dx) < 12) {
        return;
      }
      state.horizontal = true;
    }

    event.preventDefault();

    state.rawDrag = dx;

    var limited = clamp(dx, -state.width, state.width);

    // 章首与章尾仍保留一点跟手位移，让用户知道已经到头，
    // 但是否跨章由未裁剪的 rawDrag 决定
    if (limited < 0 && state.page >= state.total - 1) {
      limited = Math.max(limited * 0.25, -40);
    }
    if (limited > 0 && state.page <= 0) {
      limited = Math.min(limited * 0.25, 40);
    }

    state.drag = limited;
    renderDuringDrag(limited);
  }

  function isBubbleTarget(node) {
    var current = node;

    while (current && current !== stage) {
      if (current.getAttribute && current.getAttribute('data-url')) {
        return true;
      }
      current = current.parentNode;
    }

    return false;
  }

  function onTouchEnd(event) {
    if (state.ignoreTouch) {
      state.ignoreTouch = false;
      return;
    }

    // 段评与本章说交给 click 处理，不触发翻页或工具栏
    if (event && isBubbleTarget(event.target)) {
      return;
    }

    if (isScrollLayout()) {
      if (state.moved || Date.now() - state.startTime >= 360) {
        return;
      }

      post({ type: 'chrome' });
      return;
    }

    var dx = state.rawDrag;
    var elapsed = Math.max(1, Date.now() - state.startTime);
    var velocity = dx / elapsed;

    if (state.horizontal) {
      var threshold = state.width * 0.18;
      var wantsNext = dx < -threshold || velocity < -0.5;
      var wantsPrev = dx > threshold || velocity > 0.5;
      var canNext = state.page < state.total - 1;
      var canPrev = state.page > 0;

      if (wantsNext && !canNext) {
        finish(false, 1);
        return;
      }
      if (wantsPrev && !canPrev) {
        finish(false, -1);
        return;
      }
      if (wantsNext) {
        finish(true, 1);
        return;
      }
      if (wantsPrev) {
        finish(true, -1);
        return;
      }

      cancelTurn();
      return;
    }

    if (state.moved || Date.now() - state.startTime >= 360) {
      return;
    }

    var ratio = state.startX / state.width;

    if (ratio < 0.3) {
      finish(state.page > 0, -1);
    } else if (ratio > 0.7) {
      finish(state.page < state.total - 1, 1);
    } else {
      post({ type: 'chrome' });
    }
  }

  stage.addEventListener(
    'scroll',
    function () {
      if (!isScrollLayout()) {
        return;
      }

      // 换章后几百毫秒内把滚动位置钉在目标比例，抵消残留惯性
      if (state.pinRatio !== null) {
        var metrics = scrollMetrics();
        var target = clamp(state.pinRatio, 0, 1) * metrics.max;

        if (Date.now() > state.pinUntil) {
          state.pinRatio = null;
        } else if (Math.abs(metrics.top - target) > 1) {
          stage.scrollTop = target;
        }
      }

      scheduleScrollNotify();
      scheduleScrollStartInfo();
    },
    { passive: true }
  );

  stage.addEventListener('touchstart', onTouchStart, { passive: true });
  stage.addEventListener('touchmove', onTouchMove, { passive: false });
  stage.addEventListener('touchend', onTouchEnd, { passive: true });
  stage.addEventListener(
    'touchcancel',
    function () {
      cancelTurn();
    },
    { passive: true }
  );

  stage.addEventListener(
    'click',
    function (event) {
      var node = event.target;
      while (node && node !== stage) {
        if (node.getAttribute && node.getAttribute('data-url')) {
          event.preventDefault();
          event.stopPropagation();
          post({ type: 'review', url: node.getAttribute('data-url') });
          return;
        }
        node = node.parentNode;
      }
    },
    true
  );

  window.__reader = {
    setContent: function (payload) {
      if (payload.style) {
        applyStyle(payload.style);
      }
      if (payload.mode) {
        state.mode = payload.mode;
      }

      var nextLayout = payload.mode === 'scroll' ? 'scroll' : 'paged';
      var layoutChanged = payload.layoutChanged === true && state.layout !== nextLayout;
      var previousLayout = state.layout;
      var previousPage = state.page;
      var previousTotal = state.total;
      var previousRatio = state.scrollRatio;

      applyLayout(nextLayout);

      state.textLength = Math.max(1, payload.textLength || 0);
      // 新正文注入后旧的命中位置全部失效
      searchState.query = '';
      searchState.matches = [];
      searchState.index = -1;
      track.innerHTML = payload.html + '<div class="track-end"></div>';
      leafTrack.innerHTML = track.innerHTML;
      turnTrack.innerHTML = track.innerHTML;
      state.page = 0;

      if (nextLayout === 'scroll') {
        var initialRatio = 0;

        if (layoutChanged && previousLayout !== 'scroll') {
          // 从分页切到滚动：按当前页起始位置换算
          initialRatio = previousTotal > 1 ? previousPage / previousTotal : 0;
        } else if (payload.startPage === 'last') {
          initialRatio = 1;
        } else if (typeof payload.ratio === 'number' && payload.ratio > 0) {
          initialRatio = clamp(payload.ratio, 0, 1);
        }

        // 切章后手指可能还按在屏幕上，忽略这一次触摸直到重新开始
        state.ignoreScrollTouch = true;
        state.edgeY = null;
        state.pendingRatio = initialRatio;
        layout(false);
        post({ type: 'ready' });
        return;
      }

      measure();
      layout(false);

      if (layoutChanged && previousLayout === 'scroll') {
        // 从滚动切到分页：按滚动比例定位到相近页
        goToPage(Math.round(previousRatio * (state.total - 1)), false);
      } else if (typeof payload.ratio === 'number' && payload.ratio > 0) {
        goToPage(Math.round(payload.ratio * (state.total - 1)), false);
      } else if (typeof payload.startPage === 'number') {
        goToPage(payload.startPage, false);
      } else if (payload.startPage === 'last') {
        goToPage(state.total - 1, false);
      }

      if (payload.animateIn) {
        var incoming = payload.startPage === 'last' ? -state.width : state.width;

        track.style.transition = 'none';
        track.style.transform =
          'translate3d(' + (-state.page * state.width + incoming) + 'px, 0, 0)';

        requestAnimationFrame(function () {
          requestAnimationFrame(function () {
            track.style.transition = EASING;
            track.style.transform =
              'translate3d(' + (-state.page * state.width) + 'px, 0, 0)';
          });
        });
      }

      post({ type: 'ready' });
    },
    setStyle: function (style) {
      applyStyle(style);
      if (style.mode) {
        state.mode = style.mode;
      }
      layout(true);
    },
    setMode: function (mode) {
      state.mode = mode;

      if (mode === 'scroll') {
        applyLayout('scroll');
        layout(true);
        return;
      }

      if (isScrollLayout()) {
        applyLayout('paged');
        layout(true);
        return;
      }

      settle(state.page);
    },
    goToPage: function (page) {
      goToPage(page, false);
    },
    /** 跳到指定段落的指定字符位置（跨页段落可定位到本页剩余内容） */
    goToParagraph: function (blockIndex, offset) {
      try {
        var block = track.querySelector('.para[data-block-index="' + blockIndex + '"]');

        if (!block) {
          return;
        }

        if (isScrollLayout()) {
          var stageRect = stage.getBoundingClientRect();
          var blockRect = block.getBoundingClientRect();
          stage.scrollTop = Math.max(0, stage.scrollTop + blockRect.top - stageRect.top - 24);
          state.scrollStart = blockIndex;
          scheduleScrollNotify();
          return;
        }

        var node = block.querySelector('.para-text');

        if (!node || !node.firstChild) {
          return;
        }

        var len = node.textContent ? node.textContent.length : 0;

        if (len === 0) {
          return;
        }

        var index = Math.max(0, Math.min(len - 1, Math.round(offset) || 0));
        var range = document.createRange();
        range.setStart(node.firstChild, index);
        range.setEnd(node.firstChild, Math.min(len, index + 1));

        var rect = range.getBoundingClientRect();
        var trackRect = track.getBoundingClientRect();
        var page = Math.floor((rect.left - trackRect.left) / state.width);

        goToPage(page, false);
      } catch (error) {
        // 定位失败时保持当前位置
      }
    },
    /**
     * 朗读高亮：blockIndex 传 -1 清除。
     * track / leafTrack / turnTrack 是三份独立 DOM，必须同步标记，
     * 否则翻页后高亮会丢失。
     */
    setTtsParagraph: function (blockIndex) {
      var roots = [track, leafTrack, turnTrack];

      for (var i = 0; i < roots.length; i++) {
        var marked = roots[i].querySelectorAll('.para-tts');

        for (var j = 0; j < marked.length; j++) {
          marked[j].classList.remove('para-tts');
        }

        if (typeof blockIndex === 'number' && blockIndex >= 0) {
          var target = roots[i].querySelector(
            '.para[data-block-index="' + blockIndex + '"] .para-text'
          );

          if (target) {
            target.classList.add('para-tts');
          }
        }
      }
    },
    goToChar: function (charIndex) {
      try {
        var nodes = track.querySelectorAll('.para-text');
        var acc = 0;

        for (var i = 0; i < nodes.length; i++) {
          var node = nodes[i];
          var len = node.textContent ? node.textContent.length : 0;

          if (charIndex < acc + len && node.firstChild) {
            if (isScrollLayout()) {
              var block = node.parentNode;
              var stageRect = stage.getBoundingClientRect();
              var blockRect = block.getBoundingClientRect();
              stage.scrollTop = Math.max(0, stage.scrollTop + blockRect.top - stageRect.top - 24);
              scheduleScrollNotify();
              return;
            }

            var offset = Math.max(0, Math.min(len - 1, charIndex - acc));
            var range = document.createRange();
            range.setStart(node.firstChild, offset);
            range.setEnd(node.firstChild, Math.min(len, offset + 1));

            var rect = range.getBoundingClientRect();
            var trackRect = track.getBoundingClientRect();
            var page = Math.floor((rect.left - trackRect.left) / state.width);

            goToPage(page, false);
            return;
          }

          acc += len;
        }
      } catch (error) {
        // 定位失败时保持当前位置
      }
    },
    /** 在已渲染的本章正文中搜索并定位到第一处命中 */
    search: function (query) {
      var text = String(query || '').trim();

      searchState.query = text;
      searchState.matches = text ? collectSearchMatches(text) : [];
      searchState.index = searchState.matches.length > 0 ? 0 : -1;

      if (searchState.index >= 0) {
        goToSearchIndex(0);
        return;
      }

      applySearchMark(-1);
      postSearchResult();
    },
    /** 在当前命中前后切换，direction 为 1 或 -1 */
    searchNext: function (direction) {
      if (searchState.matches.length === 0) {
        postSearchResult();
        return;
      }

      goToSearchIndex(searchState.index + (direction < 0 ? -1 : 1));
    },
    /** 跳到指定下标的命中 */
    searchTo: function (index) {
      if (searchState.matches.length === 0) {
        return;
      }

      goToSearchIndex(index);
    },
    clearSearch: function () {
      searchState.query = '';
      searchState.matches = [];
      searchState.index = -1;
      applySearchMark(-1);
      postSearchResult();
    }
  };

  window.addEventListener('resize', function () {
    layout(true);
  });

  function boot() {
    measure();
    post({ type: 'boot' });
  }

  if (document.readyState === 'complete') {
    boot();
  } else {
    window.addEventListener('load', boot);
  }
})();
</script>
</body>
</html>`;
