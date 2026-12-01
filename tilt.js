/**
 * tilt.js — スマホの向き（ジャイロ＋加速度の合成値）を扱う共通モジュール
 *
 * deviceorientation の alpha / beta / gamma から「画面」の向きを 3x3 行列で求める。
 * 画面の回転（縦持ち・横持ち）も考慮するので、どの持ち方でも同じ軸で扱える。
 *
 * 2種類の角度を提供する：
 *  - getRelative(): リセット時の画面を基準にした左右・上下の角度（度）
 *                   持ち方に関係なく X/Y が同じ感度になる。平置きでも使える。
 *  - getWorld():    重力を基準にした方位(yaw)・仰角(pitch)（度）。リセット時を 0 にする。
 *                   3D空間で周りを見回す・照準を合わせる用途向け。
 *
 * 角度の符号：右を向く/右に倒す = +X（yaw +）、上を向く = +Y（pitch +）
 */
(function (global) {
    const DEG = Math.PI / 180;

    // 端末座標 → 地球座標（x:東, y:北, z:上）の回転行列 R = Rz(alpha) Rx(beta) Ry(gamma)
    function deviceMatrix(alpha, beta, gamma) {
        const a = alpha * DEG, b = beta * DEG, g = gamma * DEG;
        const ca = Math.cos(a), sa = Math.sin(a);
        const cb = Math.cos(b), sb = Math.sin(b);
        const cg = Math.cos(g), sg = Math.sin(g);
        // 行優先 [m00,m01,m02, m10,m11,m12, m20,m21,m22]
        return [
            ca * cg - sa * sb * sg, -sa * cb, ca * sg + sa * sb * cg,
            sa * cg + ca * sb * sg,  ca * cb, sa * sg - ca * sb * cg,
            -cb * sg,                sb,      cb * cg
        ];
    }

    function mul(A, B) {
        const C = new Array(9);
        for (let r = 0; r < 3; r++) {
            for (let c = 0; c < 3; c++) {
                C[r * 3 + c] = A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c];
            }
        }
        return C;
    }

    function transpose(A) {
        return [A[0], A[3], A[6], A[1], A[4], A[7], A[2], A[5], A[8]];
    }

    function getScreenAngle() {
        if (screen.orientation && typeof screen.orientation.angle === 'number') {
            return screen.orientation.angle;
        }
        if (typeof window.orientation === 'number') {
            return (window.orientation + 360) % 360; // 古いiOS用
        }
        return 0;
    }

    // 画面座標（右, 上, 手前）→ 端末座標。列ベクトルがそれぞれ画面の右・上・手前。
    function screenMatrix(angleDeg) {
        const t = angleDeg * DEG, c = Math.cos(t), s = Math.sin(t);
        return [
            c,  s, 0,
            -s, c, 0,
            0,  0, 1
        ];
    }

    const state = {
        R: null,        // 端末 → 地球 の回転行列（最新）
        M: null,        // 画面 → 地球 の回転行列
        fixedScreen: false, // true: 画面回転に反応しない（開始/リセット時の画面の向きで固定）
        screenAngle: 0,
        M0: null,       // リセット時の M
        yaw0: 0,
        pitch0: 0,
        hasAlpha: false,
        active: false,
        listeners: []
    };

    // 画面の「奥」方向（-手前）を地球座標で
    function forwardOf(M) {
        return [-M[2], -M[5], -M[8]];
    }

    function worldAngles(M) {
        const f = forwardOf(M);
        const yaw = Math.atan2(f[0], f[1]) / DEG;                         // 北から東回り
        const pitch = Math.atan2(f[2], Math.hypot(f[0], f[1])) / DEG;      // 水平から上向き
        return { yaw, pitch };
    }

    function wrap180(d) {
        d = ((d + 180) % 360 + 360) % 360 - 180;
        return d;
    }

    function onOrientation(e) {
        if (e.beta === null || e.gamma === null) return;
        state.hasAlpha = typeof e.alpha === 'number';
        state.R = deviceMatrix(state.hasAlpha ? e.alpha : 0, e.beta, e.gamma);
        const angle = state.fixedScreen ? state.screenAngle : getScreenAngle();
        state.M = mul(state.R, screenMatrix(angle));
        state.active = true;
        if (!state.M0) calibrate();
        state.listeners.forEach(fn => fn());
    }

    function calibrate() {
        if (state.fixedScreen && state.R) {
            // 画面回転に反応しないモードでも、リセット時だけは今の画面の向きを取り込み直す
            state.screenAngle = getScreenAngle();
            state.M = mul(state.R, screenMatrix(state.screenAngle));
        }
        if (!state.M) return;
        state.M0 = state.M.slice();
        const w = worldAngles(state.M);
        state.yaw0 = w.yaw;
        state.pitch0 = w.pitch;
    }

    const Tilt = {
        get active() { return state.active; },
        get hasGyro() { return state.hasAlpha; },

        /**
         * opts.fixedScreen = true で画面回転（縦横の切り替え）に反応しない。
         * 開始時（とリセット時）の画面の向きのまま角度を計算し、回転で正面が勝手に変わらない。
         */
        start(opts) {
            opts = opts || {};
            state.fixedScreen = !!opts.fixedScreen;
            state.screenAngle = getScreenAngle();
            window.addEventListener('deviceorientation', onOrientation);
            if (state.fixedScreen) return;
            const reset = () => { state.M0 = null; };
            if (screen.orientation && screen.orientation.addEventListener) {
                screen.orientation.addEventListener('change', reset);
            } else {
                window.addEventListener('orientationchange', reset);
            }
        },

        /** iOS 13+ では許可が必要。ボタンのクリック内で呼ぶこと。結果: 'granted' | 'denied' | 'unsupported' | 'error' */
        async requestPermission() {
            if (typeof DeviceOrientationEvent === 'undefined') return 'unsupported';
            if (typeof DeviceOrientationEvent.requestPermission === 'function') {
                try {
                    const res = await DeviceOrientationEvent.requestPermission();
                    if (res === 'granted') { state.M0 = null; return 'granted'; }
                    return 'denied';
                } catch (err) {
                    console.error(err);
                    return 'error';
                }
            }
            state.M0 = null;
            return 'granted';
        },

        /** iOS のように許可ボタンが必要な端末か */
        needsPermission() {
            return typeof DeviceOrientationEvent !== 'undefined' &&
                typeof DeviceOrientationEvent.requestPermission === 'function';
        },

        /** 今の向きを正面（0,0）にする */
        calibrate,

        /** センサー値が更新されるたびに呼ばれる */
        onChange(fn) { state.listeners.push(fn); },

        /** リセット時の画面を基準にした角度（度）。x:右が+, y:上が+ */
        getRelative() {
            if (!state.M || !state.M0) return { x: 0, y: 0 };
            // 現在の画面の向きを、リセット時の画面座標で表す
            const Mrel = mul(transpose(state.M0), state.M);
            const fx = -Mrel[2], fy = -Mrel[5], fz = -Mrel[8]; // 奥方向（基準では (0,0,-1)）
            return {
                x: Math.atan2(fx, -fz) / DEG,
                y: Math.atan2(fy, Math.hypot(fx, fz)) / DEG
            };
        },

        /** 重力基準の方位・仰角（度）。リセット時を 0 とする */
        getWorld() {
            if (!state.M) return { yaw: 0, pitch: 0 };
            const w = worldAngles(state.M);
            return { yaw: wrap180(w.yaw - state.yaw0), pitch: w.pitch - state.pitch0 };
        }
    };

    global.Tilt = Tilt;
})(window);
