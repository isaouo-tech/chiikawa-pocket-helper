// ==UserScript==
// @name         栗子饅頭手遊商店小幫手 (Chiikawa Pocket 雙端聯動版)
// @namespace    http://tampermonkey.net/
// @version      3.4.0
// @description  栗子饅頭雙端版：列表卡片直接加購（手機雙排自適應）、防漏單依序排隊加購、進入購物車雙段自動下拉至結帳鈕、同步官網購物車，並支援一鍵匯入「吉派坦」記帳本
// @match        https://chiikawa-pocket-goods-store.com/*
// @match        https://*.chiikawa-pocket-goods-store.com/*
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  // ==================== 背景隱藏 iframe 自動加購模式 ====================
  const params = new URLSearchParams(window.location.search);
  if (params.get('cw_bg_add') === '1') {
    const qtyTarget = Math.max(1, parseInt(params.get('cw_qty') || '1', 10));
    let hasClickedAdd = false;
    let reported = false;

    const reportResult = (ok) => {
      if (reported) return;
      reported = true;
      try {
        window.parent.postMessage({ type: 'CWP_BG_ADD_DONE', ok: !!ok, url: window.location.href }, '*');
      } catch (e) {}
    };

    if (/cart/i.test(window.location.pathname)) {
      reportResult(true);
      return;
    }

    const origFetch = window.fetch;
    window.fetch = async function (...args) {
      const res = await origFetch.apply(this, args);
      if (hasClickedAdd) {
        const reqUrl = String(args[0] && args[0].url ? args[0].url : args[0]);
        if (/cart/i.test(reqUrl) && (res.ok || res.status === 0 || res.status === 302)) {
          setTimeout(() => reportResult(true), 200);
        }
      }
      return res;
    };

    const origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this._cwUrl = String(url || '');
      return origOpen.call(this, method, url, ...rest);
    };
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (...args) {
      this.addEventListener('loadend', () => {
        if (hasClickedAdd && /cart/i.test(this._cwUrl || '') && (this.status === 200 || this.status === 0 || this.status === 302)) {
          setTimeout(() => reportResult(true), 200);
        }
      });
      return origSend.apply(this, args);
    };

    let tries = 0;
    const clickLoop = setInterval(() => {
      tries++;
      const txt = document.body ? document.body.innerText : '';

      if (hasClickedAdd && /カートに追加しました|カートを見る|レジへ進む/.test(txt)) {
        clearInterval(clickLoop);
        reportResult(true);
        return;
      }

      if (hasClickedAdd) return;

      const allAddBtns = Array.from(document.querySelectorAll('button, input[type="submit"], a[role="button"]'))
        .filter(el => {
          const label = (el.textContent || el.value || '').trim();
          return /カートに入れる|カートに追加/.test(label) && !el.disabled;
        });

      const addBtn = allAddBtns.find(el => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }) || allAddBtns[0];

      if (addBtn) {
        clearInterval(clickLoop);

        let delayBeforeClick = 80;
        const qtySel = document.querySelector('select[name*="quantity"], select[id*="quantity"], select');
        if (qtySel && qtySel.value !== String(qtyTarget)) {
          qtySel.value = String(qtyTarget);
          qtySel.dispatchEvent(new Event('input', { bubbles: true }));
          qtySel.dispatchEvent(new Event('change', { bubbles: true }));
          delayBeforeClick = 200;
        }

        setTimeout(() => {
          hasClickedAdd = true;
          addBtn.click();
          setTimeout(() => reportResult(true), 1200);
        }, delayBeforeClick);
      } else if (tries > 30) {
        clearInterval(clickLoop);
        reportResult(false);
      }
    }, 220);
    return;
  }

  // ==================== 主視窗邏輯 ====================
  const CART_STORE_KEY = 'cwp_marron_cart_v3';
  const TRACKER_URL_KEY = 'cwp_marron_tracker_url';
  const POS_KEY = 'cwp_marron_capsule_pos_v2';

  let pendingTasks = [];
  let isProcessing = false;
  let isOpen = false;
  let lastTrackedHref = '';
  let cartScrollHandled = false;
  let cartScrollWatcher = null;

  function utf8ToB64(str) {
    return btoa(unescape(encodeURIComponent(str)));
  }

  function getSavedCart() {
    try { return JSON.parse(localStorage.getItem(CART_STORE_KEY)) || []; } catch (e) { return []; }
  }

  function saveCart(list) {
    localStorage.setItem(CART_STORE_KEY, JSON.stringify(list));
    updatePill();
    if (isOpen) renderDrawer();
  }

  function addItemToSavedCart(item) {
    const list = getSavedCart();
    const exist = list.find(it => it.url === item.url);
    if (exist) {
      exist.qty = (exist.qty || 1) + item.qty;
      if (item.jpy > 0) exist.jpy = item.jpy;
      if (item.img) exist.img = item.img;
    } else {
      list.push({
        url: item.url,
        name: item.name,
        jpy: item.jpy || 0,
        qty: item.qty || 1,
        img: item.img || ''
      });
    }
    saveCart(list);
  }

  function showMarronToast(msg, isWarn = false) {
    let el = document.getElementById('cwp-marron-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'cwp-marron-toast';
      el.style.cssText = `
        position: fixed; top: 18px; left: 50%; transform: translateX(-50%);
        z-index: 2147483647; padding: 10px 18px; border-radius: 14px;
        font-size: 13px; font-weight: 800; color: #FFF7E6;
        border: 1.5px solid #E5B567; box-shadow: 0 6px 20px rgba(0,0,0,0.26);
        transition: opacity 0.2s; pointer-events: none; max-width: 90vw; text-align: center;
      `;
      document.body.appendChild(el);
    }
    el.style.background = isWarn ? '#B71C1C' : '#8B4513';
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.style.opacity = '0'; }, 2200);
  }

  function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
  }

  function isElementVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 10 && rect.height > 10;
  }

  // ==================== 進入購物車雙段自動捲動至結帳按鈕 ====================
  function findCheckoutButtonOnCartPage() {
    const allClickables = Array.from(document.querySelectorAll('button, a, input[type="submit"], [role="button"]'))
      .filter(el => {
        if (el.closest('#cwp-marron-pill, #cwp-marron-modal')) return false;
        if (el.closest('header, nav')) return false;
        if (!isElementVisible(el)) return false;

        const label = (el.textContent || el.value || '').replace(/\s+/g, '').trim();
        const href = el.getAttribute('href') || '';

        // 排除非結帳按鈕（繼續購物、刪除、加購、商品卡片連結）
        if (/買い物を続ける|ショッピングを続ける|削除|取り消し|カートに入れる|直接加購|一覧|トップ/.test(label)) return false;
        if (/\/products\/|\/items\/|\/goods\//.test(href)) return false;

        const isCheckoutText = /購入|レジ|注文|決済|お会計|手続き|checkout/i.test(label) && label.length <= 24;
        const isCheckoutHref = /checkout|order|purchase|payment/i.test(href) && !/history|list/i.test(href);
        return isCheckoutText || isCheckoutHref;
      });

    if (allClickables.length === 0) return null;

    // 優先選擇主要 CTA 按鈕（較大顆或非 disabled）
    const enabledBtns = allClickables.filter(el => !el.disabled && el.getAttribute('aria-disabled') !== 'true');
    const pool = enabledBtns.length > 0 ? enabledBtns : allClickables;
    return pool[pool.length - 1];
  }

  function scrollToCheckoutElement(btn, highlight = true) {
    if (!btn) return;
    btn.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (highlight) {
      const origShadow = btn.style.boxShadow;
      const origTransition = btn.style.transition;
      btn.style.transition = 'box-shadow 0.25s ease';
      btn.style.boxShadow = '0 0 0 4px #F6D379, 0 0 18px rgba(229, 181, 103, 0.95)';
      setTimeout(() => {
        btn.style.boxShadow = origShadow;
        btn.style.transition = origTransition;
      }, 2400);
    }
  }

  function checkRouteAndAutoScroll(forceReset = false) {
    const currentHref = window.location.href.split('#')[0];
    if (forceReset || currentHref !== lastTrackedHref) {
      lastTrackedHref = currentHref;
      cartScrollHandled = false;
      clearInterval(cartScrollWatcher);
    }

    if (!/cart/i.test(window.location.pathname)) {
      cartScrollHandled = false;
      clearInterval(cartScrollWatcher);
      return;
    }

    if (cartScrollHandled) return;
    clearInterval(cartScrollWatcher);

    let attempts = 0;
    cartScrollWatcher = setInterval(() => {
      attempts++;
      if (!/cart/i.test(window.location.pathname) || cartScrollHandled) {
        clearInterval(cartScrollWatcher);
        return;
      }

      const checkoutBtn = findCheckoutButtonOnCartPage();
      if (checkoutBtn) {
        cartScrollHandled = true;
        clearInterval(cartScrollWatcher);

        syncFromOfficialCartDom(true);

        // 第一段捲動：偵測到結帳鈕後立即定位
        setTimeout(() => {
          const btn1 = findCheckoutButtonOnCartPage() || checkoutBtn;
          scrollToCheckoutElement(btn1, true);
          showMarronToast('🍺 已自動定位至結帳按鈕！');
        }, 200);

        // 第二段補正捲動：避免商品明細晚 0.5 秒渲染完畢把按鈕往下推
        setTimeout(() => {
          if (!/cart/i.test(window.location.pathname)) return;
          const btn2 = findCheckoutButtonOnCartPage();
          if (btn2) {
            const rect = btn2.getBoundingClientRect();
            if (rect.top < 0 || rect.bottom > window.innerHeight - 60) {
              scrollToCheckoutElement(btn2, false);
            }
          }
        }, 850);
      } else if (attempts > 35) {
        clearInterval(cartScrollWatcher);
      }
    }, 280);
  }

  // ==================== 隱藏 iframe 執行器與單線依序排隊 ====================
  function runIframeAdd(task) {
    return new Promise((resolve) => {
      const iframe = document.createElement('iframe');
      iframe.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-9999px;';
      const sep = task.url.includes('?') ? '&' : '?';
      iframe.src = `${task.url}${sep}cw_bg_add=1&cw_qty=${task.qty}&_t=${Date.now()}`;

      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        window.removeEventListener('message', onMsg);
        clearTimeout(timer);
        setTimeout(() => iframe.remove(), 250);
        resolve(!!ok);
      };

      const onMsg = (ev) => {
        if (ev.data && ev.data.type === 'CWP_BG_ADD_DONE') {
          finish(ev.data.ok);
        }
      };
      window.addEventListener('message', onMsg);

      iframe.onload = () => {
        try {
          if (/cart/i.test(iframe.contentWindow.location.pathname || '')) {
            finish(true);
          }
        } catch (e) {}
      };

      const timer = setTimeout(() => finish(false), 8000);
      document.body.appendChild(iframe);
    });
  }

  async function pumpQueue() {
    if (isProcessing) return;
    isProcessing = true;
    updatePill();

    while (pendingTasks.length > 0) {
      const task = pendingTasks.shift();
      updatePill();

      if (task.btnEl) {
        task.btnEl.textContent = task._retried ? '🔄 重試中...' : '⏳ 加入中...';
      }

      const ok = await runIframeAdd(task);

      if (ok) {
        addItemToSavedCart(task);
        if (task.btnEl) {
          const cur = getSavedCart().find(it => it.url === task.url);
          const total = cur ? cur.qty : task.qty;
          task.btnEl.textContent = `🍺 已加 (${total})`;
          task.btnEl.style.background = '#2E7D32';
          task.btnEl.style.color = '#FFF';
        }
        showMarronToast(`🌰 ハーッ！已加入 ${task.name} x${task.qty}`);
      } else if (!task._retried) {
        task._retried = true;
        pendingTasks.unshift(task);
        showMarronToast(`⏳ ${task.name} 載入較慢，自動重試中...`, true);
      } else {
        if (task.btnEl) {
          const cur = getSavedCart().find(it => it.url === task.url);
          if (cur) {
            task.btnEl.textContent = `🍺 已加 (${cur.qty})`;
            task.btnEl.style.background = '#2E7D32';
          } else {
            task.btnEl.textContent = '🌰 直接加購';
            task.btnEl.style.background = 'linear-gradient(135deg,#9C5221,#8B4513)';
          }
        }
        showMarronToast(`❌ ${task.name} 未能加入（可能已售完）`, true);
      }

      updatePill();
      if (pendingTasks.length > 0) {
        await sleep(250);
      }
    }

    isProcessing = false;
    updatePill();
  }

  // ==================== 價格與商品主圖反向定位演算法（手機雙排自適應） ====================
  function injectPocketCards() {
    const isNarrowScreen = window.innerWidth <= 640;
    const links = document.querySelectorAll('a[href*="/products/"], a[href*="/items/"], a[href*="/goods/"]');

    links.forEach(a => {
      const href = a.getAttribute('href') || '';
      if (!href || /cart/i.test(href)) return;
      const fullUrl = new URL(href, window.location.origin).href.split('?')[0].split('#')[0];

      let outerCard = a;
      let whiteBox = null;

      for (let step = 0; step < 7; step++) {
        if (!outerCard.parentElement) break;
        const parent = outerCard.parentElement;
        const linkCount = parent.querySelectorAll('a[href*="/products/"], a[href*="/items/"], a[href*="/goods/"]').length;
        if (linkCount > 1) break;
        outerCard = parent;

        const bg = window.getComputedStyle(outerCard).backgroundColor;
        if (bg === 'rgb(255, 255, 255)' && outerCard.querySelector('img') && /¥\s*[\d,]+/.test(outerCard.innerText || '')) {
          whiteBox = outerCard;
        }
      }

      if (!whiteBox) {
        whiteBox = Array.from(outerCard.querySelectorAll('div, article, section')).find(el => {
          const bg = window.getComputedStyle(el).backgroundColor;
          return bg === 'rgb(255, 255, 255)' && el.querySelector('img') && /¥\s*[\d,]+/.test(el.innerText || '');
        }) || outerCard;
      }

      if (!whiteBox || whiteBox.dataset.cwpMarronBound === '1') return;
      const fullText = whiteBox.innerText || '';
      if (!/¥\s*[\d,]+/.test(fullText) || !whiteBox.querySelector('img')) return;
      whiteBox.dataset.cwpMarronBound = '1';

      whiteBox.style.height = 'auto';
      whiteBox.style.minHeight = 'auto';
      whiteBox.style.overflow = 'visible';

      const priceMatch = fullText.replace(/,/g, '').match(/¥\s*(\d+)/);
      const jpyPrice = priceMatch ? parseInt(priceMatch[1], 10) : 0;
      const cleanLines = fullText.split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('¥') && !/獲得ポイント|SOLD/i.test(s));
      const itemName = cleanLines[0] || '手遊周邊商品';
      const imgEl = whiteBox.querySelector('img');
      const itemImg = imgEl ? (imgEl.currentSrc || imgEl.src || '') : '';

      const savedEntry = getSavedCart().find(it => it.url === fullUrl);
      let qty = 1;

      const bar = document.createElement('div');
      if (isNarrowScreen) {
        bar.style.cssText = `
          display: flex; flex-direction: column; gap: 5px; margin-top: 8px;
          padding-top: 8px; border-top: 1px dashed #D8C2B2; width: 100%;
          position: relative; z-index: 25; box-sizing: border-box;
        `;
        bar.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;width:100%;height:28px;border:1.5px solid #8B4513;border-radius:8px;background:#FFF7E6;overflow:hidden;box-sizing:border-box;">
            <button type="button" class="cwp-dec" style="width:36px;height:100%;border:none;background:transparent;font-size:15px;font-weight:900;color:#8B4513;cursor:pointer;">−</button>
            <span class="cwp-qval" style="flex:1;text-align:center;font-size:13px;font-weight:900;color:#4A2511;">1</span>
            <button type="button" class="cwp-inc" style="width:36px;height:100%;border:none;background:transparent;font-size:15px;font-weight:900;color:#8B4513;cursor:pointer;">+</button>
          </div>
          <button type="button" class="cwp-add" style="width:100%;height:32px;border:none;border-radius:8px;background:${savedEntry ? '#2E7D32' : 'linear-gradient(135deg,#9C5221,#8B4513)'};color:#FFF7E6;font-size:12px;font-weight:800;cursor:pointer;letter-spacing:0.5px;">
            ${savedEntry ? `🍺 已加 (${savedEntry.qty})` : '🌰 直接加購'}
          </button>
        `;
      } else {
        bar.style.cssText = `
          display: flex; align-items: center; gap: 6px; margin-top: 8px;
          padding-top: 8px; border-top: 1px dashed #D8C2B2; width: 100%;
          position: relative; z-index: 25; box-sizing: border-box;
        `;
        bar.innerHTML = `
          <div style="display:flex;align-items:center;border:1.5px solid #8B4513;border-radius:8px;background:#FFF7E6;overflow:hidden;flex-shrink:0;">
            <button type="button" class="cwp-dec" style="width:26px;height:28px;border:none;background:transparent;font-weight:900;color:#8B4513;cursor:pointer;">−</button>
            <span class="cwp-qval" style="min-width:22px;text-align:center;font-size:12px;font-weight:900;color:#4A2511;">1</span>
            <button type="button" class="cwp-inc" style="width:26px;height:28px;border:none;background:transparent;font-weight:900;color:#8B4513;cursor:pointer;">+</button>
          </div>
          <button type="button" class="cwp-add" style="flex:1;min-width:0;height:30px;border:none;border-radius:8px;background:${savedEntry ? '#2E7D32' : 'linear-gradient(135deg,#9C5221,#8B4513)'};color:#FFF7E6;font-size:12px;font-weight:800;cursor:pointer;white-space:nowrap;">
            ${savedEntry ? `🍺 已加 (${savedEntry.qty})` : '🌰 直接加購'}
          </button>
        `;
      }

      ['click', 'pointerdown', 'mousedown', 'touchstart'].forEach(evtName => {
        bar.addEventListener(evtName, (e) => {
          e.stopPropagation();
          if (evtName === 'click') e.preventDefault();
        });
      });

      const qSpan = bar.querySelector('.cwp-qval');
      const addBtn = bar.querySelector('.cwp-add');

      bar.querySelector('.cwp-dec').onclick = (e) => {
        e.preventDefault(); e.stopPropagation();
        if (qty > 1) { qty--; qSpan.textContent = String(qty); }
      };
      bar.querySelector('.cwp-inc').onclick = (e) => {
        e.preventDefault(); e.stopPropagation();
        qty++; qSpan.textContent = String(qty);
      };
      addBtn.onclick = (e) => {
        e.preventDefault(); e.stopPropagation();

        const queuedSame = pendingTasks.find(t => t.url === fullUrl && !t._retried);
        if (queuedSame) {
          queuedSame.qty += qty;
          addBtn.textContent = `⏳ 排隊中 (+${queuedSame.qty})`;
          updatePill();
          return;
        }

        addBtn.textContent = isProcessing ? '⏳ 排隊中...' : '⏳ 加入中...';
        pendingTasks.push({
          url: fullUrl,
          name: itemName,
          jpy: jpyPrice,
          qty: qty,
          img: itemImg,
          btnEl: addBtn,
          _retried: false
        });
        updatePill();
        pumpQueue();
      };

      const pointLeaf = Array.from(whiteBox.querySelectorAll('span, p, div')).find(el => {
        return el.children.length === 0 && /獲得ポイント/.test(el.textContent || '');
      });
      let pointRow = null;
      if (pointLeaf) {
        const parentTxt = pointLeaf.parentElement ? (pointLeaf.parentElement.textContent || '').trim() : '';
        pointRow = (pointLeaf.parentElement && !/¥/.test(parentTxt) && parentTxt.length < 40)
          ? pointLeaf.parentElement
          : pointLeaf;
      }

      const priceRow = Array.from(whiteBox.querySelectorAll('div, p, span')).find(el => {
        const t = (el.textContent || '').trim();
        return /¥\s*[\d,]+/.test(t) && !/獲得ポイント/.test(t) && t.length < 25;
      });

      const anchorRow = pointRow || priceRow;
      if (anchorRow && anchorRow.parentElement) {
        anchorRow.parentElement.style.height = 'auto';
        anchorRow.parentElement.style.paddingBottom = '10px';
        anchorRow.insertAdjacentElement('afterend', bar);
      } else {
        whiteBox.appendChild(bar);
      }
    });
  }

  // ==================== 同步官網購物車 & 匯出至「吉派坦」 ====================
  function syncFromOfficialCartDom(silent = false) {
    if (!/cart/i.test(window.location.pathname)) {
      if (!silent) {
        showMarronToast('請先點右側「🍺 前往購物車 →」進入購物車頁再同步！', true);
      }
      return;
    }
    const rows = document.querySelectorAll('[class*="cart"] li, [class*="cart-item"], tr, article');
    const synced = [];
    rows.forEach(row => {
      const txt = row.innerText || '';
      const pm = txt.replace(/,/g, '').match(/¥\s*(\d+)/);
      const link = row.querySelector('a[href*="/products/"], a[href*="/items/"], a[href*="/goods/"]');
      const img = row.querySelector('img');
      if (pm && link) {
        const lines = txt.split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('¥'));
        const qInput = row.querySelector('input[type="number"], select');
        synced.push({
          url: new URL(link.getAttribute('href'), window.location.origin).href.split('?')[0],
          name: lines[0] || '手遊周邊商品',
          jpy: parseInt(pm[1], 10),
          qty: qInput ? Math.max(1, parseInt(qInput.value, 10) || 1) : 1,
          img: img ? (img.currentSrc || img.src || '') : ''
        });
      }
    });
    if (synced.length > 0) {
      saveCart(synced);
      if (!silent) {
        showMarronToast(`🔄 已同步官網購物車（共 ${synced.length} 項）！`);
      }
    } else if (!silent) {
      showMarronToast('購物車頁面目前沒有可同步的商品', true);
    }
  }

  function exportPocketToTracker() {
    let trackerUrl = (localStorage.getItem(TRACKER_URL_KEY) || '').trim();
    if (!trackerUrl) {
      trackerUrl = prompt('請貼上你的「吉派坦」GitHub Pages 網址：') || '';
      if (!trackerUrl.trim()) return;
      trackerUrl = trackerUrl.trim();
      localStorage.setItem(TRACKER_URL_KEY, trackerUrl);
    }

    const list = getSavedCart();
    if (list.length === 0) {
      showMarronToast('目前小幫手購物車是空的，請先加購商品！', true);
      return;
    }

    const payload = utf8ToB64(JSON.stringify({
      source: 'pocket',
      items: list.map(it => ({
        name: it.name,
        jpy: it.jpy || 0,
        qty: it.qty || 1,
        img: it.img || '',
        url: it.url || ''
      }))
    }));
    window.open(trackerUrl.split('#')[0] + `#import=${payload}`, '_blank');
  }

  // ==================== 栗子饅頭雙端 UI（跨裝置拖曳膠囊 + 抽屜/彈窗） ====================
  const isMobile = () => window.innerWidth < 768;

  const pillBox = document.createElement('div');
  pillBox.id = 'cwp-marron-pill';
  pillBox.style.cssText = `
    position: fixed; right: 14px;
    bottom: calc(18px + env(safe-area-inset-bottom, 0px));
    z-index: 2147483645; display: flex; align-items: center; gap: 6px;
    background: linear-gradient(135deg, #9C5221, #8B4513);
    border: 2px solid #E5B567; border-radius: 999px;
    padding: 6px 8px 6px 14px; color: #FFF7E6;
    box-shadow: 0 6px 18px rgba(139, 69, 19, 0.4);
    font-family: -apple-system, BlinkMacSystemFont, sans-serif;
    touch-action: none; user-select: none;
  `;
  pillBox.innerHTML = `
    <button type="button" id="cwp-pill-main" style="border:none;background:none;color:#FFF7E6;font-size:13px;font-weight:800;cursor:pointer;">🌰 已加 0 件</button>
    <a href="/cart" id="cwp-go-cart" style="background:#E5B567;color:#4A2511;text-decoration:none;font-size:12px;font-weight:900;padding:5px 10px;border-radius:999px;">🍺 前往購物車 →</a>
  `;

  try {
    const savedPos = JSON.parse(localStorage.getItem(POS_KEY));
    if (savedPos && typeof savedPos.left === 'number' && typeof savedPos.top === 'number') {
      pillBox.style.left = Math.min(window.innerWidth - 200, Math.max(8, savedPos.left)) + 'px';
      pillBox.style.top = Math.min(window.innerHeight - 50, Math.max(8, savedPos.top)) + 'px';
      pillBox.style.right = 'auto';
      pillBox.style.bottom = 'auto';
    }
  } catch (e) {}

  document.body.appendChild(pillBox);

  document.getElementById('cwp-go-cart').addEventListener('click', () => {
    setTimeout(() => checkRouteAndAutoScroll(true), 120);
  });

  let dragging = false, dragDist = 0, sx = 0, sy = 0, ol = 0, ot = 0;
  pillBox.addEventListener('pointerdown', (e) => {
    if (e.target.tagName === 'A') return;
    dragging = true;
    dragDist = 0;
    const r = pillBox.getBoundingClientRect();
    sx = e.clientX; sy = e.clientY; ol = r.left; ot = r.top;
    pillBox.setPointerCapture(e.pointerId);
  });
  pillBox.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - sx, dy = e.clientY - sy;
    dragDist = Math.hypot(dx, dy);
    if (dragDist > 6) {
      pillBox.style.left = Math.min(window.innerWidth - pillBox.offsetWidth - 6, Math.max(6, ol + dx)) + 'px';
      pillBox.style.top = Math.min(window.innerHeight - pillBox.offsetHeight - 6, Math.max(6, ot + dy)) + 'px';
      pillBox.style.right = 'auto';
      pillBox.style.bottom = 'auto';
    }
  });
  pillBox.addEventListener('pointerup', (e) => {
    if (!dragging) return;
    dragging = false;
    pillBox.releasePointerCapture(e.pointerId);
    if (dragDist > 6) {
      const r = pillBox.getBoundingClientRect();
      localStorage.setItem(POS_KEY, JSON.stringify({ left: r.left, top: r.top }));
    } else {
      toggleDrawer();
    }
  });

  const backdrop = document.createElement('div');
  backdrop.id = 'cwp-marron-modal';
  backdrop.style.cssText = `
    display: none; position: fixed; inset: 0; z-index: 2147483646;
    background: rgba(58, 28, 8, 0.52);
    font-family: -apple-system, BlinkMacSystemFont, sans-serif;
  `;
  document.body.appendChild(backdrop);

  const modal = document.createElement('div');
  backdrop.appendChild(modal);

  function applyLayout() {
    if (isMobile()) {
      backdrop.style.alignItems = 'flex-end';
      backdrop.style.justifyContent = 'center';
      modal.style.cssText = `
        width: 100%; max-height: 76vh; background: #FFF7E6;
        border-top: 3px solid #8B4513; border-radius: 22px 22px 0 0;
        padding: 16px 14px calc(18px + env(safe-area-inset-bottom, 0px));
        color: #4A2511; display: flex; flex-direction: column; gap: 10px;
        box-shadow: 0 -8px 28px rgba(0,0,0,0.28);
      `;
    } else {
      backdrop.style.alignItems = 'center';
      backdrop.style.justifyContent = 'center';
      modal.style.cssText = `
        width: 420px; max-width: 92vw; max-height: 80vh; background: #FFF7E6;
        border: 2.5px solid #8B4513; border-radius: 20px; padding: 18px;
        color: #4A2511; display: flex; flex-direction: column; gap: 12px;
        box-shadow: 0 14px 36px rgba(0,0,0,0.32);
      `;
    }
  }

  function updatePill() {
    const total = getSavedCart().reduce((s, it) => s + (it.qty || 1), 0);
    const btn = document.getElementById('cwp-pill-main');
    if (btn) {
      const queuedCount = pendingTasks.length + (isProcessing ? 1 : 0);
      btn.textContent = queuedCount > 0
        ? `⏳ 排隊 ${queuedCount} 件 (已加 ${total})`
        : `🌰 已加 ${total} 件`;
    }
  }

  function toggleDrawer(force) {
    isOpen = typeof force === 'boolean' ? force : !isOpen;
    backdrop.style.display = isOpen ? 'flex' : 'none';
    if (isOpen) {
      applyLayout();
      renderDrawer();
    }
  }

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) toggleDrawer(false);
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen) toggleDrawer(false);
  });

  function renderDrawer() {
    const list = getSavedCart();
    const savedTracker = localStorage.getItem(TRACKER_URL_KEY) || '';

    const itemsHtml = list.length === 0
      ? `<div style="text-align:center;color:#8D6E63;font-size:12px;padding:14px 0;">尚未加購任何商品</div>`
      : list.map((it, idx) => `
          <div style="display:flex;align-items:center;gap:8px;background:#FFF;border:1px solid #E6D2B5;padding:7px 9px;border-radius:10px;">
            <img src="${it.img || ''}" style="width:42px;height:42px;border-radius:6px;object-fit:cover;background:#FAF0DC;">
            <div style="flex:1;min-width:0;">
              <div style="font-size:12px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${it.name}</div>
              <div style="font-size:11px;color:#9C5221;font-weight:800;">¥${(it.jpy || 0).toLocaleString()} × ${it.qty}</div>
            </div>
            <button type="button" data-idx="${idx}" class="cwp-rm" style="border:none;background:#FFEBEE;color:#C62828;border-radius:6px;padding:4px 8px;font-size:11px;font-weight:800;cursor:pointer;">✕</button>
          </div>
        `).join('');

    modal.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <strong style="font-size:15px;color:#8B4513;">🌰 栗子饅頭手遊小幫手</strong>
        <button type="button" id="cwp-m-close" style="border:none;background:#F3E2C7;color:#8B4513;border-radius:8px;padding:4px 10px;font-weight:900;cursor:pointer;">✕</button>
      </div>

      <div style="overflow-y:auto;flex:1;display:flex;flex-direction:column;gap:7px;">${itemsHtml}</div>

      <div style="display:flex;gap:6px;">
        <button type="button" id="cwp-m-sync" style="flex:1;padding:7px;border:1.5px solid #8B4513;border-radius:9px;background:#FFF;color:#8B4513;font-size:11px;font-weight:800;cursor:pointer;">🔄 同步官網購物車</button>
        <button type="button" id="cwp-m-clear" style="flex:1;padding:7px;border:1.5px solid #FFCDD2;border-radius:9px;background:#FFEBEE;color:#C62828;font-size:11px;font-weight:800;cursor:pointer;">🗑️ 清空紀錄</button>
      </div>

      <div style="border-top:1.5px dashed #D7B88E;padding-top:8px;display:flex;flex-direction:column;gap:6px;">
        <input id="cwp-m-tracker" type="text" value="${savedTracker}" placeholder="貼上「吉派坦」記帳網址 (github.io)" style="width:100%;padding:7px 10px;border:1.5px solid #D7B88E;border-radius:9px;font-size:12px;background:#FFF;">
        <button type="button" id="cwp-m-export" style="width:100%;padding:10px;border:none;border-radius:11px;background:linear-gradient(135deg,#E5B567,#B86B11);color:#FFF;font-size:13px;font-weight:900;cursor:pointer;box-shadow:0 3px 10px rgba(184,107,17,0.3);">⚔️ 匯入討伐帳本</button>
      </div>
    `;

    modal.querySelector('#cwp-m-close').onclick = () => toggleDrawer(false);
    modal.querySelector('#cwp-m-sync').onclick = () => syncFromOfficialCartDom(false);
    modal.querySelector('#cwp-m-clear').onclick = () => saveCart([]);
    modal.querySelector('#cwp-m-tracker').onchange = (e) => {
      localStorage.setItem(TRACKER_URL_KEY, e.target.value.trim());
    };
    modal.querySelector('#cwp-m-export').onclick = exportPocketToTracker;
    modal.querySelectorAll('.cwp-rm').forEach(btn => {
      btn.onclick = () => {
        const l = getSavedCart();
        l.splice(Number(btn.dataset.idx), 1);
        saveCart(l);
      };
    });
  }

  updatePill();
  injectPocketCards();
  checkRouteAndAutoScroll(true);

  // 定期檢查網址變化（相容 Next.js 各種路由切換方式）
  setInterval(() => {
    if (window.location.href.split('#')[0] !== lastTrackedHref) {
      checkRouteAndAutoScroll(true);
    }
  }, 400);

  const ob = new MutationObserver(() => {
    injectPocketCards();
    checkRouteAndAutoScroll(false);
  });
  ob.observe(document.body, { childList: true, subtree: true });
})();