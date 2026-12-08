const { chromium } = require('playwright');

const PORTAL_URL = 'https://script.google.com/macros/s/AKfycby2a7aa0FdJBFtJmgPqi6N_rxff2TnXm510CiN7uphqvfc9z-yFjvyawzzMr9J5Wf8T/exec';
const STUDENT_ID = process.env.PORTAL_STUDENT_ID;
const PASSWORD = process.env.PORTAL_PASSWORD;
const MESS_LAT = 25.172760;
const MESS_LNG = 75.913848;

// Edit any number (1 to 5) to customize ratings for each meal on each day
const DAILY_RATINGS = {
    Monday:    { Breakfast: 4, Lunch: 4, 'Evening Snacks': 4, Dinner: 4 },
    Tuesday:   { Breakfast: 3, Lunch: 3, 'Evening Snacks': 3, Dinner: 3 },
    Wednesday: { Breakfast: 3, Lunch: 3, 'Evening Snacks': 3, Dinner: 3 },
    Thursday:  { Breakfast: 4, Lunch: 4, 'Evening Snacks': 4, Dinner: 4 },
    Friday:    { Breakfast: 3, Lunch: 3, 'Evening Snacks': 3, Dinner: 3 },
    Saturday:  { Breakfast: 3, Lunch: 3, 'Evening Snacks': 3, Dinner: 3 },
    Sunday:    { Breakfast: 5, Lunch: 5, 'Evening Snacks': 5, Dinner: 5 }
};

if (!STUDENT_ID || !PASSWORD) {
    console.error('Missing PORTAL_STUDENT_ID or PORTAL_PASSWORD secrets.');
    process.exit(1);
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function getTodayScheduleIST() {
    const dayName = new Intl.DateTimeFormat('en-US', {
        weekday: 'long',
        timeZone: 'Asia/Kolkata'
    }).format(new Date());
    const dayConfig = DAILY_RATINGS[dayName];
    return { dayName, dayConfig };
}

function getMealStars(dayConfig, mealName) {
    let raw = 3;
    if (typeof dayConfig === 'number') {
        raw = dayConfig;
    } else if (dayConfig && typeof dayConfig[mealName] === 'number') {
        raw = dayConfig[mealName];
    }
    return Math.min(5, Math.max(1, Math.round(raw)));
}

function classifyMessage(msg) {
    const text = String(msg || '').trim();
    if (!text) return 'UNKNOWN';
    if (/already\s*(submitted|given|rated|done|exists|recorded)/i.test(text)) return 'ALREADY_DONE';
    if (/success|thank|submitted|saved|recorded/i.test(text) && !/not\s*submitted|failed|error/i.test(text)) return 'SUCCESS';
    if (/error|fail|please|missing|required|select|rate\s*all|invalid|try\s*again|location|confirm/i.test(text)) return 'ERROR';
    return 'UNKNOWN';
}

async function getPortalFrame(page, timeoutMs = 45000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        for (const frame of page.frames()) {
            try {
                const matched = await frame.evaluate(() => {
                    if (!document.body) return false;
                    const hasInputs = Boolean(document.querySelector('select, input[type="password"], button'));
                    const txt = document.body.innerText || '';
                    return hasInputs && /Kota VPRP|Select Center|Mess Feedback|Meal Type/i.test(txt);
                });
                if (matched) return frame;
            } catch {
                // Ignore cross-origin or detached frames while loading
            }
        }
        await wait(500);
    }
    throw new Error('Could not find the Kota VPRP portal iframe.');
}

async function waitForDomQuiet(frame, quietMs = 900, maxMs = 8000) {
    try {
        await frame.evaluate(({ quietMs, maxMs }) => {
            return new Promise((resolve) => {
                if (!document.body) return resolve();
                let quietTimer = null;
                let maxTimer = null;
                const finish = () => {
                    observer.disconnect();
                    clearTimeout(quietTimer);
                    clearTimeout(maxTimer);
                    resolve();
                };
                const resetQuiet = () => {
                    clearTimeout(quietTimer);
                    quietTimer = setTimeout(finish, quietMs);
                };
                const observer = new MutationObserver(() => resetQuiet());
                observer.observe(document.body, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ['disabled', 'class', 'style', 'hidden', 'aria-busy']
                });
                resetQuiet();
                maxTimer = setTimeout(finish, maxMs);
            });
        }, { quietMs, maxMs });
    } catch {
        await wait(quietMs);
    }
}

async function clearAnyModal(frame) {
    let clickedAny = false;
    let lastText = '';
    for (let i = 0; i < 6; i++) {
        const res = await frame.evaluate(() => {
            const isVisible = (el) => {
                if (!el || !el.isConnected) return false;
                const s = window.getComputedStyle(el);
                if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0;
            };
            const scopes = [...document.querySelectorAll('[role="dialog"], .modal, .swal2-container, .swal-modal, .dialog, .popup, .alert-modal')].filter(isVisible);
            for (const scope of scopes) {
                const btn = [...scope.querySelectorAll('button, input[type="button"], a')].find(
                    (b) => isVisible(b) && /^(ok|okay|done|close|got it|continue)$/i.test((b.textContent || b.value || '').trim())
                );
                if (btn) {
                    const text = (scope.innerText || '').trim();
                    btn.click();
                    return { clicked: true, text };
                }
            }
            const fallback = [...document.querySelectorAll('button, input[type="button"], a')].find(
                (b) => isVisible(b) && /^(ok|okay|got it)$/i.test((b.textContent || b.value || '').trim())
            );
            if (fallback) {
                const container = fallback.closest('div, section, dialog') || fallback.parentElement;
                const text = (container?.innerText || '').trim();
                fallback.click();
                return { clicked: true, text };
            }
            return { clicked: false, text: '' };
        }).catch(() => ({ clicked: false, text: '' }));

        if (!res.clicked) break;
        clickedAny = true;
        if (res.text) lastText = res.text;
        await wait(400);
    }
    return { clickedAny, text: lastText };
}

async function getPageState(frame) {
    return frame.evaluate(() => {
        const isVisible = (el) => {
            if (!el || !el.isConnected) return false;
            const s = window.getComputedStyle(el);
            if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
        };

        const mealSel = [...document.querySelectorAll('select')].find(
            (s) => isVisible(s) && [...s.options].some((o) => /breakfast|lunch|dinner/i.test(o.text + ' ' + o.value))
        );
        const submitCandidates = [...document.querySelectorAll('button, input[type="submit"], input[type="button"], a.btn, [role="button"]')].filter(isVisible);
        const submitBtn =
            submitCandidates.find((b) => /submit\s*feedback/i.test((b.textContent || b.value || '').trim())) ||
            submitCandidates.find((b) => /^submit$/i.test((b.textContent || b.value || '').trim())) ||
            submitCandidates.find((b) => /submit/i.test((b.textContent || b.value || '').trim()));

        const checkboxes = [...document.querySelectorAll('input[type="checkbox"]')];
        const locCb = checkboxes.find((cb) => {
            const ctx = (cb.closest('label, div, p, li, span')?.textContent || '') + ' ' + (cb.id || '') + ' ' + (cb.name || '');
            return /mess|location|confirm/i.test(ctx);
        }) || checkboxes[0];

        const loaders = [...document.querySelectorAll('.spinner, .loader, .loading, .overlay, [class*="spinner"], [class*="loader"], [aria-busy="true"]')];
        const busy = Boolean(
            (submitBtn && (submitBtn.disabled || /submitting|loading|saving|please\s*wait|processing/i.test(submitBtn.textContent || submitBtn.value || ''))) ||
            (mealSel && mealSel.disabled) ||
            loaders.some(isVisible)
        );

        const passInput = document.querySelector('input[type="password"]');
        return {
            onLogin: Boolean(passInput && isVisible(passInput)),
            hasMealSelect: Boolean(mealSel),
            mealValue: mealSel ? mealSel.value : '',
            hasSubmit: Boolean(submitBtn && !submitBtn.disabled),
            cbChecked: locCb ? locCb.checked : null,
            busy
        };
    }).catch(() => ({ onLogin: false, hasMealSelect: false, mealValue: '', hasSubmit: false, cbChecked: null, busy: true }));
}

async function injectGeolocation(page, lat, lng) {
    let patchedFrames = 0;
    for (const f of page.frames()) {
        try {
            const u = f.url();
            if (u && u.startsWith('http')) {
                await page.context().grantPermissions(['geolocation'], { origin: new URL(u).origin }).catch(() => {});
            }
        } catch {}

        const ok = await f.evaluate(({ lat, lng }) => {
            const makePos = () => ({
                coords: {
                    latitude: lat,
                    longitude: lng,
                    accuracy: 15,
                    altitude: null,
                    altitudeAccuracy: null,
                    heading: null,
                    speed: null
                },
                timestamp: Date.now()
            });

            const fakeGet = function (success) {
                if (typeof success === 'function') setTimeout(() => success(makePos()), 20);
            };
            const fakeWatch = function (success) {
                if (typeof success === 'function') setTimeout(() => success(makePos()), 20);
                return 1;
            };
            const fakeGeo = {
                getCurrentPosition: fakeGet,
                watchPosition: fakeWatch,
                clearWatch() {}
            };

            if (window.Geolocation && window.Geolocation.prototype) {
                try {
                    Object.defineProperty(window.Geolocation.prototype, 'getCurrentPosition', {
                        value: fakeGet,
                        writable: true,
                        configurable: true
                    });
                    Object.defineProperty(window.Geolocation.prototype, 'watchPosition', {
                        value: fakeWatch,
                        writable: true,
                        configurable: true
                    });
                } catch {}
            }

            try {
                if (navigator.geolocation) {
                    navigator.geolocation.getCurrentPosition = fakeGet;
                    navigator.geolocation.watchPosition = fakeWatch;
                    navigator.geolocation.clearWatch = () => {};
                }
            } catch {}

            try {
                Object.defineProperty(navigator, 'geolocation', {
                    get: () => fakeGeo,
                    configurable: true
                });
            } catch {}

            try {
                Object.defineProperty(Navigator.prototype, 'geolocation', {
                    get: () => fakeGeo,
                    configurable: true
                });
            } catch {}

            if (navigator.permissions && navigator.permissions.query) {
                const origQuery = navigator.permissions.query.bind(navigator.permissions);
                navigator.permissions.query = (desc) => {
                    if (desc && desc.name === 'geolocation') {
                        return Promise.resolve({ state: 'granted', onchange: null });
                    }
                    return origQuery(desc);
                };
            }
            return true;
        }, { lat, lng }).catch(() => false);

        if (ok) patchedFrames++;
    }
    console.log(`Geolocation active on ${patchedFrames} frame(s).`);
}

async function login(page) {
    const frame = await getPortalFrame(page);
    console.log('Portal frame found. Starting login...');

    const start = Date.now();
    let centerSelected = false;
    while (Date.now() - start < 40000) {
        centerSelected = await frame.evaluate(() => {
            const selects = document.querySelectorAll('select');
            if (selects.length < 2) return false;
            const c = selects[0];
            const opt = [...c.options].find((o) => /kota/i.test(o.value + ' ' + o.text));
            if (!opt) return false;
            c.value = opt.value;
            c.dispatchEvent(new Event('input', { bubbles: true }));
            c.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
        });
        if (centerSelected) break;
        await wait(400);
    }
    if (!centerSelected) throw new Error('Center dropdown did not load.');
    console.log('Center selected. Waiting for student list...');

    const stuStart = Date.now();
    let stuSelected = false;
    while (Date.now() - stuStart < 40000) {
        stuSelected = await frame.evaluate((studentId) => {
            const selects = document.querySelectorAll('select');
            if (selects.length < 2) return false;
            const s = selects[1];
            const opt = [...s.options].find((o) => o.text.includes(studentId) || o.value.includes(studentId));
            if (!opt) return false;
            s.value = opt.value;
            s.dispatchEvent(new Event('input', { bubbles: true }));
            s.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
        }, STUDENT_ID);
        if (stuSelected) break;
        await wait(350);
    }
    if (!stuSelected) throw new Error(`Student ID ${STUDENT_ID} not found.`);
    console.log('Student selected. Entering password and logging in...');

    await waitForDomQuiet(frame, 500, 3000);

    await frame.evaluate((pwd) => {
        const passInput = document.querySelector('input[type="password"]');
        if (!passInput) throw new Error('Password field missing');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        if (setter) setter.call(passInput, pwd);
        else passInput.value = pwd;
        passInput.dispatchEvent(new Event('input', { bubbles: true }));
        passInput.dispatchEvent(new Event('change', { bubbles: true }));

        const form = passInput.closest('form');
        const btns = [...(form || document).querySelectorAll('button, input[type="submit"], input[type="button"]')];
        const loginBtn = btns.find((b) => /login|sign\s*in/i.test((b.textContent || b.value || '').trim())) || btns[btns.length - 1];
        if (loginBtn) loginBtn.click();
    }, PASSWORD);

    const loginStart = Date.now();
    let fallbackUsed = false;
    while (Date.now() - loginStart < 35000) {
        const state = await getPageState(frame);
        if (!state.onLogin) {
            console.log('Logged in successfully.');
            return frame;
        }
        if (!fallbackUsed && Date.now() - loginStart > 6000 && !state.busy) {
            fallbackUsed = true;
            await frame.evaluate(() => {
                const passInput = document.querySelector('input[type="password"]');
                const form = passInput?.closest('form');
                if (form && typeof form.requestSubmit === 'function') form.requestSubmit();
            }).catch(() => {});
        }
        await wait(400);
    }
    throw new Error('Login timed out — check password or portal availability.');
}

async function openMessFeedback(page, frame) {
    console.log('Opening Mess Feedback...');
    const start = Date.now();
    let lastClick = 0;

    while (Date.now() - start < 35000) {
        frame = await getPortalFrame(page, 15000);
        const state = await getPageState(frame);
        if (state.hasMealSelect) {
            console.log('Mess Feedback form is open.');
            await waitForDomQuiet(frame, 700, 4000);
            return frame;
        }

        if (!state.busy && Date.now() - lastClick > 3000) {
            const clicked = await frame.evaluate(() => {
                const isVisible = (el) => {
                    if (!el || !el.isConnected) return false;
                    const s = window.getComputedStyle(el);
                    if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
                    const r = el.getBoundingClientRect();
                    return r.width > 0 && r.height > 0;
                };
                const matches = [...document.querySelectorAll('button, a, div, span, li, p, h1, h2, h3, h4, td')]
                    .filter((el) => isVisible(el) && /mess\s*feedback/i.test((el.textContent || '').trim()) && el.textContent.trim().length < 80)
                    .sort((a, b) => a.textContent.length - b.textContent.length);

                if (matches.length === 0) return false;
                const target = matches[0];
                const clickable = target.closest('button, a, [onclick], [role="button"], .card, .btn, .nav-item, li') || target;
                clickable.scrollIntoView({ behavior: 'instant', block: 'center' });
                clickable.click();
                return true;
            }).catch(() => false);

            if (clicked) lastClick = Date.now();
        }
        await wait(500);
    }
    throw new Error('Could not open Mess Feedback form.');
}

async function processSingleMeal(frame, meal, dialogState, targetStars) {
    const readyStart = Date.now();
    let targetVal = null;
    while (Date.now() - readyStart < 35000) {
        await clearAnyModal(frame);
        const state = await getPageState(frame);
        if (!state.busy && state.hasMealSelect && state.hasSubmit) {
            targetVal = await frame.evaluate((pattern) => {
                const re = new RegExp(pattern, 'i');
                const isVisible = (el) => el && el.isConnected && el.getBoundingClientRect().width > 0;
                const sel = [...document.querySelectorAll('select')].find(
                    (s) => isVisible(s) && [...s.options].some((o) => /breakfast|lunch|dinner/i.test(o.text + ' ' + o.value))
                );
                if (!sel) return null;
                const opt = [...sel.options].find((o) => !o.disabled && re.test(o.text.trim() + ' ' + o.value.trim()));
                return opt ? opt.value : null;
            }, meal.pattern);
            if (targetVal !== null) break;
        }
        await wait(300);
    }
    if (targetVal === null) return 'NO_OPTION';

    await waitForDomQuiet(frame, 700, 4000);

    const selectAckBefore = dialogState.count;
    for (let attempt = 0; attempt < 6; attempt++) {
        await frame.evaluate((val) => {
            const isVisible = (el) => el && el.isConnected && el.getBoundingClientRect().width > 0;
            const sel = [...document.querySelectorAll('select')].find(
                (s) => isVisible(s) && [...s.options].some((o) => /breakfast|lunch|dinner/i.test(o.text + ' ' + o.value))
            );
            if (!sel) return;
            const opt = [...sel.options].find((o) => o.value === val);
            if (!opt) return;
            sel.focus();
            sel.value = opt.value;
            sel.selectedIndex = opt.index;
            opt.selected = true;
            sel.dispatchEvent(new Event('input', { bubbles: true }));
            sel.dispatchEvent(new Event('change', { bubbles: true }));
        }, targetVal);

        const waitBusy = Date.now();
        while (Date.now() - waitBusy < 15000) {
            const st = await getPageState(frame);
            if (!st.busy) break;
            await wait(250);
        }
        await waitForDomQuiet(frame, 700, 5000);

        if (dialogState.count > selectAckBefore && classifyMessage(dialogState.lastMsg) === 'ALREADY_DONE') {
            return 'ALREADY_DONE';
        }
        const modalAfterSelect = await clearAnyModal(frame);
        if (modalAfterSelect.clickedAny && classifyMessage(modalAfterSelect.text) === 'ALREADY_DONE') {
            return 'ALREADY_DONE';
        }

        const stAfter = await getPageState(frame);
        if (stAfter.mealValue === targetVal && !stAfter.busy) break;
    }

    const stCheck = await getPageState(frame);
    if (stCheck.mealValue !== targetVal) return 'SELECT_FAILED';

    let prevCount = 0;
    let stableCount = 0;
    const starWaitStart = Date.now();
    while (Date.now() - starWaitStart < 15000) {
        const st = await getPageState(frame);
        if (st.busy) {
            prevCount = 0;
            await wait(300);
            continue;
        }
        const curCount = await frame.evaluate((rating) => {
            const isVisible = (el) => {
                if (!el || !el.isConnected) return false;
                const s = window.getComputedStyle(el);
                return s.display !== 'none' && s.visibility !== 'hidden' && el.getBoundingClientRect().width > 0;
            };
            const radioGroups = new Set();
            document.querySelectorAll('input[type="radio"]').forEach((r) => {
                radioGroups.add(r.name || r.closest('div, td, li, fieldset')?.id || r);
            });
            const starContainers = [...document.querySelectorAll('div, ul, span, td, p')].filter((el) => {
                if (!isVisible(el)) return false;
                if (el.querySelector('select, input[type="text"], input[type="checkbox"], input[type="radio"], button')) return false;
                const kids = [...el.children].filter(isVisible);
                if (kids.length !== 5) return false;
                return kids.every(
                    (c) => /^(i|span|label|svg|a|li)$/i.test(c.tagName) || /star|rate|rating/i.test(c.className || '') || /[★☆]/.test(c.textContent || '')
                );
            });
            const dataTarget = [...document.querySelectorAll(`[data-rating="${rating}"], [data-value="${rating}"], [data-star="${rating}"]`)].filter(isVisible);
            return Math.max(radioGroups.size, starContainers.length, dataTarget.length);
        }, targetStars);
        if (curCount > 0 && curCount === prevCount) {
            stableCount = curCount;
            break;
        }
        prevCount = curCount;
        await wait(400);
    }
    if (stableCount === 0) return 'NO_STARS';

    const fillResult = await frame.evaluate(({ expectedMealVal, rating }) => {
        const isVisible = (el) => {
            if (!el || !el.isConnected) return false;
            const s = window.getComputedStyle(el);
            return s.display !== 'none' && s.visibility !== 'hidden' && el.getBoundingClientRect().width > 0;
        };

        const applyStars = () => {
            let count = 0;
            const handled = new Set();
            const targetStr = String(rating);
            const targetIdx = rating - 1;

            const radioGroups = {};
            document.querySelectorAll('input[type="radio"]').forEach((r) => {
                const key = r.name || r.closest('div, td, li, fieldset')?.id || 'g_' + Math.random();
                (radioGroups[key] = radioGroups[key] || []).push(r);
            });
            Object.values(radioGroups).forEach((radios) => {
                if (radios.length < rating) return;
                const target = radios.find((r) => r.value === targetStr) || radios[targetIdx];
                if (target) {
                    if (!target.checked) {
                        target.click();
                        if (!target.checked && target.labels?.[0]) target.labels[0].click();
                        if (!target.checked) {
                            target.checked = true;
                            target.dispatchEvent(new Event('change', { bubbles: true }));
                        }
                    }
                    const box = target.closest('div, ul, span, td, p');
                    if (box) handled.add(box);
                    count++;
                }
            });

            const containers = [...document.querySelectorAll('div, ul, span, td, p')].filter((el) => {
                if (handled.has(el) || !isVisible(el)) return false;
                if (el.querySelector('select, input[type="text"], input[type="checkbox"], input[type="radio"], button')) return false;
                const kids = [...el.children].filter(isVisible);
                if (kids.length !== 5) return false;
                return kids.every(
                    (c) => /^(i|span|label|svg|a|li)$/i.test(c.tagName) || /star|rate|rating/i.test(c.className || '') || /[★☆]/.test(c.textContent || '')
                );
            });
            containers.forEach((box) => {
                const kids = [...box.children].filter(isVisible);
                if (kids[targetIdx]) {
                    kids[targetIdx].scrollIntoView({ behavior: 'instant', block: 'center' });
                    kids[targetIdx].click();
                    handled.add(box);
                    count++;
                }
            });

            document.querySelectorAll(`[data-rating="${rating}"], [data-value="${rating}"], [data-star="${rating}"]`).forEach((el) => {
                if (!isVisible(el)) return;
                for (const h of handled) {
                    if (h.contains(el)) return;
                }
                el.click();
                count++;
            });

            return count;
        };

        const starred = applyStars();

        let cbOk = false;
        const checkboxes = [...document.querySelectorAll('input[type="checkbox"]')];
        const cb = checkboxes.find((c) => {
            const ctx = (c.closest('label, div, p, li, span')?.textContent || '') + ' ' + (c.id || '') + ' ' + (c.name || '');
            return /mess|location|confirm/i.test(ctx);
        }) || checkboxes[0];

        if (cb) {
            if (!cb.checked) {
                cb.click();
                if (!cb.checked && cb.labels?.[0]) cb.labels[0].click();
                if (!cb.checked) {
                    cb.checked = true;
                    cb.dispatchEvent(new Event('input', { bubbles: true }));
                    cb.dispatchEvent(new Event('change', { bubbles: true }));
                }
            }
            cbOk = cb.checked;
        }

        const sel = [...document.querySelectorAll('select')].find(
            (s) => isVisible(s) && [...s.options].some((o) => /breakfast|lunch|dinner/i.test(o.text + ' ' + o.value))
        );
        return { starred, cbOk, mealStillSelected: Boolean(sel && sel.value === expectedMealVal) };
    }, { expectedMealVal: targetVal, rating: targetStars });

    if (!fillResult.mealStillSelected) return 'SELECT_FAILED';
    await waitForDomQuiet(frame, 450, 2500);

    const ackBefore = dialogState.count;
    const submitTime = Date.now();
    console.log(`Submitting ${meal.name} (${targetStars}★ x ${fillResult.starred}, location: ${fillResult.cbOk})...`);

    const clickedSubmit = await frame.evaluate(() => {
        const isVisible = (el) => {
            if (!el || !el.isConnected) return false;
            const s = window.getComputedStyle(el);
            return s.display !== 'none' && s.visibility !== 'hidden' && el.getBoundingClientRect().width > 0;
        };
        const candidates = [...document.querySelectorAll('button, input[type="submit"], input[type="button"], a.btn, [role="button"]')].filter(isVisible);
        const btn =
            candidates.find((b) => /submit\s*feedback/i.test((b.textContent || b.value || '').trim())) ||
            candidates.find((b) => /^submit$/i.test((b.textContent || b.value || '').trim())) ||
            candidates.find((b) => /submit/i.test((b.textContent || b.value || '').trim()));
        if (!btn || btn.disabled) return false;
        btn.scrollIntoView({ behavior: 'instant', block: 'center' });
        btn.click();
        return true;
    });

    if (!clickedSubmit) return 'NO_SUBMIT_BTN';

    let sawBusy = false;
    let outcome = 'TIMEOUT';

    while (Date.now() - submitTime < 60000) {
        await wait(300);
        const elapsedMs = Date.now() - submitTime;

        if (dialogState.count > ackBefore) {
            const cls = classifyMessage(dialogState.lastMsg);
            outcome = cls === 'ERROR' ? 'RETRY_NEEDED' : cls === 'ALREADY_DONE' ? 'ALREADY_DONE' : 'OK';
            break;
        }

        const modal = await clearAnyModal(frame);
        if (modal.clickedAny) {
            const cls = classifyMessage(modal.text);
            outcome = cls === 'ERROR' ? 'RETRY_NEEDED' : cls === 'ALREADY_DONE' ? 'ALREADY_DONE' : 'OK';
            break;
        }

        const st = await getPageState(frame);
        if (st.busy) sawBusy = true;

        const silentReset = st.cbChecked === false || (st.hasMealSelect && st.mealValue !== targetVal);
        if (!st.busy && silentReset && elapsedMs > 1000) {
            outcome = 'OK';
            break;
        }

        if (sawBusy && !st.busy && elapsedMs > 1500) {
            await wait(1000);
            if (dialogState.count > ackBefore) {
                const cls = classifyMessage(dialogState.lastMsg);
                outcome = cls === 'ERROR' ? 'RETRY_NEEDED' : cls === 'ALREADY_DONE' ? 'ALREADY_DONE' : 'OK';
                break;
            }
            const postModal = await clearAnyModal(frame);
            if (postModal.clickedAny) {
                const cls = classifyMessage(postModal.text);
                outcome = cls === 'ERROR' ? 'RETRY_NEEDED' : cls === 'ALREADY_DONE' ? 'ALREADY_DONE' : 'OK';
                break;
            }
            outcome = 'OK';
            break;
        }

        if (!sawBusy && elapsedMs >= 10000 && st.hasSubmit && st.mealValue === targetVal) {
            outcome = 'RETRY_NEEDED';
            break;
        }
    }

    await clearAnyModal(frame);
    const coolStart = Date.now();
    while (Date.now() - coolStart < 20000) {
        const st = await getPageState(frame);
        if (!st.busy) break;
        await wait(300);
    }
    await waitForDomQuiet(frame, 1000, 8000);
    await clearAnyModal(frame);

    return outcome;
}

(async () => {
    const { dayName, dayConfig } = getTodayScheduleIST();
    const meals = [
        { name: 'Breakfast', pattern: 'breakfast' },
        { name: 'Lunch', pattern: 'lunch' },
        { name: 'Evening Snacks', pattern: 'evening|snack' },
        { name: 'Dinner', pattern: 'dinner' }
    ];

    const planSummary = meals.map((m) => `${m.name}: ${getMealStars(dayConfig, m.name)}★`).join(' | ');
    console.log(`Today (IST): ${dayName} -> ${planSummary}`);

    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
        timezoneId: 'Asia/Kolkata',
        locale: 'en-IN',
        viewport: { width: 1280, height: 900 },
        permissions: ['geolocation'],
        geolocation: { latitude: MESS_LAT, longitude: MESS_LNG, accuracy: 15 }
    });
    await context.grantPermissions(['geolocation']);

    const page = await context.newPage();

    const dialogState = { count: 0, lastMsg: '' };
    page.on('dialog', async (dialog) => {
        dialogState.count++;
        dialogState.lastMsg = dialog.message().trim();
        console.log(`[Alert #${dialogState.count}]: ${dialogState.lastMsg}`);
        await dialog.accept().catch(() => {});
    });

    try {
        console.log('Opening Kota VPRP portal...');
        await page.goto(PORTAL_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });

        let frame = await login(page);
        frame = await openMessFeedback(page, frame);

        for (const meal of meals) {
            const mealStars = getMealStars(dayConfig, meal.name);
            await injectGeolocation(page, MESS_LAT, MESS_LNG);
            let result = await processSingleMeal(frame, meal, dialogState, mealStars);

            for (let retry = 1; retry <= 2 && ['SELECT_FAILED', 'NO_STARS', 'RETRY_NEEDED'].includes(result); retry++) {
                console.log(`Retrying ${meal.name} (${retry}/2)...`);
                await clearAnyModal(frame);
                await waitForDomQuiet(frame, 1000, 5000);
                await injectGeolocation(page, MESS_LAT, MESS_LNG);
                result = await processSingleMeal(frame, meal, dialogState, mealStars);
            }

            if (result === 'OK' || result === 'ALREADY_DONE') {
                console.log(`✅ ${meal.name} (${mealStars}★): ${result}`);
            } else {
                throw new Error(`${meal.name} failed with status: ${result}`);
            }
        }

        console.log(`🎉 All 4 meals submitted successfully for ${dayName} (${planSummary})!`);
    } catch (err) {
        console.error('❌ Run failed:', err.message);
        await page.screenshot({ path: 'error-screenshot.png', fullPage: true }).catch(() => {});
        process.exitCode = 1;
    } finally {
        await browser.close();
    }
})();
