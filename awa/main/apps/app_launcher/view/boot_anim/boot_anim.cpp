/*
 * SPDX-FileCopyrightText: 2025 M5Stack Technology CO LTD
 *
 * SPDX-License-Identifier: MIT
 */
/* 开机动画：B4 分层浮起 + 背光渐亮
 *
 * 设计要点（对应"闪白/跳变"的根因）：
 *  1. 背光在 HAL init 里已置 0，并推过一帧黑，GRAM 是干净的；
 *  2. 本文件只把 CARDPUTER / ADV 字标画进 GRAM（两行分层），不申请任何 sprite ——
 *     整屏 240x135 的 sprite 在这台机器上必然分配失败，所以一个字节都不能要；
 *  3. 亮度交给背光 PWM：4.1s 内按 gamma 曲线从 0 拉到"设置里的亮度"，
 *     期间像素一个都不重画，所以不可能闪、不可能跳；
 *  4. 分层落位只重绘约 10 帧（都在背光 <25% 的阶段），之后 3.1s 静止；
 *  5. 交棒不做叠化：压暗到 35% → 推桌面第一帧 → 200ms 拉回，视觉上是一次"呼吸"。
 *
 * 字体/图标零依赖：两行字标直接按行从一张 114x62 的 flash 位图里切出来推屏。
 */
#include "../../app_launcher.h"
#include "assets/logo_adv.h"
#include <hal/hal.h>
#include <hal/utils/perf.h>
#include <mooncake_log.h>
#include <math.h>

using namespace mooncake;

namespace {

/* ---- 时间轴（ms，相对 boot_start） ---- */
constexpr uint32_t T_BLACK  = 300;   /* 纯黑：先把 logo 推进 GRAM，此时看不见 */
constexpr uint32_t T_SETTLE = 1300;  /* 落位结束（从 T_BLACK 起算 1000ms） */
constexpr uint32_t T_DIM    = 4400;  /* 渐亮结束，开始压暗准备交棒 */
constexpr uint32_t T_SWAP   = 4520;  /* 换帧：桌面第一帧上屏 */
constexpr uint32_t T_END    = 4720;  /* 背光拉回目标值，开机结束 */

constexpr float DIM_LEVEL = 0.35f;   /* 换帧时的亮度（相对目标） */

/* ---- logo 资产：114x62，R5G6B5，白色字标 ---- */
constexpr int LOGO_W = 114;
constexpr int LOGO_H = 62;
constexpr int LOGO_X = (240 - LOGO_W) / 2;  /* 63 */
constexpr int LOGO_Y = (135 - LOGO_H) / 2;  /* 36 */

/* 上面一行 "CARDPUTER" 占 15 行，下面是 "ADV"；两行分层各自浮起 */
constexpr int SPLIT_ROW = 15;
constexpr int TOP_H     = SPLIT_ROW;
constexpr int BOT_H     = LOGO_H - SPLIT_ROW;

/* 起始偏移：字标从上方落下，ADV 从下方浮起，都在 1s 内缓出归位 */
constexpr int TOP_DY0 = -8;
constexpr int BOT_DY0 = 10;

struct BootState {
    bool     active      = false;
    bool     done        = false;  /* 整个上电周期只播一次，launcher 被重建也不重播 */
    bool     swapped     = false;
    bool     settled     = false;
    uint32_t t0          = 0;
    int      last_dy_top = 0;
    int      last_dy_bot = 0;
    int      last_duty   = -1;
};

BootState _st;

inline float clampf(float v, float a, float b) { return v < a ? a : (v > b ? b : v); }

inline float easeOutCubic(float t)
{
    const float u = 1.0f - t;
    return 1.0f - u * u * u;
}

/* 感知亮度 → 背光占空比：LEDC 占空比与视觉亮度约 2.2 次方关系，不取反会"先亮后闷" */
uint8_t gammaDuty(float perceived, uint8_t target)
{
    perceived = clampf(perceived, 0.0f, 1.0f);
    if (perceived <= 0.0f) return 0;
    if (perceived >= 1.0f) return target;
    return (uint8_t)(powf(perceived, 1.0f / 2.2f) * (float)target + 0.5f);
}

void applyDuty(uint8_t duty)
{
    if ((int)duty == _st.last_duty) return;
    _st.last_duty = (int)duty;
    GetHAL().applyDisplayBrightness(duty);
}

/* 画一帧分层画面。黑底像素本来就是黑的，直接覆盖即可。
 * 每帧先清一次两行可能占到的并集区域，避免拖影（此时背光很低，看不见闪烁）。 */
void drawLayered(int dy_top, int dy_bot)
{
    auto& d = GetHAL().display();
    d.fillRect(LOGO_X, LOGO_Y + TOP_DY0, LOGO_W, LOGO_H + (BOT_DY0 - TOP_DY0), TFT_BLACK);
    d.pushImage(LOGO_X, LOGO_Y + dy_top, LOGO_W, TOP_H, image_data_logo_adv);
    d.pushImage(LOGO_X, LOGO_Y + SPLIT_ROW + dy_bot, LOGO_W, BOT_H,
                image_data_logo_adv + LOGO_W * SPLIT_ROW);
}

}  // namespace

void Launcher::boot_start()
{
    if (_st.done) {
        /* launcher 被重建时不重播开机动画，直接把背光恢复成设置值 */
        GetHAL().applyDisplayBrightness(GetHAL().displayBrightnessTarget());
        return;
    }
    _st          = BootState{};
    _st.active   = true;
    _st.t0       = GetHAL().millis();
    _st.last_duty = -1;

    auto& d = GetHAL().display();
    d.setBrightness(0);
    d.fillScreen(TFT_BLACK);

    /* 第一帧就画在最外侧的起始偏移上：落位动画的起点 */
    drawLayered(TOP_DY0, BOT_DY0);
    _st.last_dy_top = TOP_DY0;
    _st.last_dy_bot = BOT_DY0;
    d.waitDisplay();

    perf_boot("boot_logo_on");
    mclog::tagInfo(getAppInfo().name,
                   "boot: B4 layered fade-in start, target duty=%u, full-screen sprite NOT used",
                   (unsigned)GetHAL().displayBrightnessTarget());
}

bool Launcher::boot_tick()
{
    if (!_st.active) return false;

    const int      el     = (int)(GetHAL().millis() - _st.t0);
    const uint8_t  target = GetHAL().displayBrightnessTarget();

    /* ---- 1) 分层落位：T_BLACK → T_SETTLE，缓出归位 ---- */
    if (el >= (int)T_BLACK && el < (int)T_SETTLE) {
        const float p = (float)(el - (int)T_BLACK) / (float)(T_SETTLE - T_BLACK);
        const float q = easeOutCubic(p);
        const int   ty = (int)lroundf((float)TOP_DY0 * (1.0f - q));
        const int   by = (int)lroundf((float)BOT_DY0 * (1.0f - q));
        if (ty != _st.last_dy_top || by != _st.last_dy_bot) {
            drawLayered(ty, by);
            _st.last_dy_top = ty;
            _st.last_dy_bot = by;
        }
    } else if (el >= (int)T_SETTLE && !_st.settled) {
        _st.settled = true;
        drawLayered(0, 0);  /* 终态补一帧，和最后一帧落位无缝 */
        GetHAL().display().waitDisplay();
    }

    /* ---- 2) 背光：渐亮 → 压暗 → 换帧 → 拉回 ---- */
    if (el < (int)T_DIM) {
        const float perceived = (float)(el - (int)T_BLACK) / (float)(T_DIM - T_BLACK);
        applyDuty(gammaDuty(perceived, target));

    } else if (el < (int)T_SWAP) {
        const float p    = (float)(el - (int)T_DIM) / (float)(T_SWAP - T_DIM);
        const float from = (float)target;
        applyDuty((uint8_t)(from + ((float)target * DIM_LEVEL - from) * p + 0.5f));

    } else {
        if (!_st.swapped) {
            _st.swapped = true;
            /* 桌面第一帧上屏（背光只有 35%，看不出硬切）。update_menu 会重绘整块
             * 240x109 主画布并推屏，正好把 logo 盖掉。 */
            update_menu(true);
            render_system_bar();
            perf_boot("boot_swap");
        }
        const float p    = (float)(el - (int)T_SWAP) / (float)(T_END - T_SWAP);
        const float from = (float)target * DIM_LEVEL;
        applyDuty((uint8_t)(from + ((float)target - from) * clampf(p, 0.0f, 1.0f) + 0.5f));

        if (el >= (int)T_END) {
            _st.active = false;
            _st.done   = true;
            applyDuty(target);
            perf_boot("boot_fade_done");
            mclog::tagInfo(getAppInfo().name, "boot: handoff done at %d ms", el);
            /* 这一帧仍返回 true：桌面已经画好了，下一帧再交回正常流程，
             * 避免同一帧里把桌面又推一次 */
            return true;
        }
    }
    return true;
}

bool Launcher::boot_active() const
{
    return _st.active;
}
