/*
 * SPDX-FileCopyrightText: 2025 M5Stack Technology CO LTD
 *
 * SPDX-License-Identifier: MIT
 */
#include "water_level.h"
#include <esp_log.h>
#include <driver/gpio.h>
#include <esp_timer.h>
#include <math.h>

static const char* TAG = "WaterLevel";

WaterLevelSensor::WaterLevelSensor(int pin) : _pin(pin) {
    // Map GPIO to ADC1 Channel for ESP32-S3
    // ADC1 supports GPIO 1-10
    switch (pin) {
        case 1: _adc_channel = ADC_CHANNEL_0; break;
        case 2: _adc_channel = ADC_CHANNEL_1; break;
        case 3: _adc_channel = ADC_CHANNEL_2; break;
        case 4: _adc_channel = ADC_CHANNEL_3; break;
        case 5: _adc_channel = ADC_CHANNEL_4; break;
        case 6: _adc_channel = ADC_CHANNEL_5; break;
        case 7: _adc_channel = ADC_CHANNEL_6; break;
        case 8: _adc_channel = ADC_CHANNEL_7; break;
        case 9: _adc_channel = ADC_CHANNEL_8; break;
        case 10: _adc_channel = ADC_CHANNEL_9; break;
        default: 
            ESP_LOGE(TAG, "Unsupported PIN for ADC1: %d", pin);
            _adc_channel = ADC_CHANNEL_1; // Fallback
            break;
    }
}

WaterLevelSensor::~WaterLevelSensor() {
    /* 注：原本这里用 M5.Power.getAdcOneShotHandle() 判断是不是共享句柄，
     * 但 fetch_repos.py 固定拉取的 M5Unified 0.2.10 没有这个接口（基线编不过，属既有问题）。
     * 现在 init() 改为自建 ADC1 单元，句柄一定是我们自己的，直接释放即可。 */
    if (_adc_handle) {
        adc_oneshot_del_unit(_adc_handle);
        _adc_handle = nullptr;
    }
}

bool WaterLevelSensor::init() {
    if (_initialized) return true;

    /* 注：原本复用 M5.Power 的共享 ADC1 单元（getAdcOneShotHandle），
     * M5Unified 0.2.10 没有该接口，改为自建；失败时按原设计走 GPIO 兜底。 */
    {
        adc_oneshot_unit_init_cfg_t unit_config = {
            .unit_id = ADC_UNIT_1,
        };
        if (adc_oneshot_new_unit(&unit_config, &_adc_handle) != ESP_OK) {
            _adc_handle = nullptr;
        }
    }
    esp_err_t ret = (_adc_handle != nullptr) ? ESP_OK : ESP_FAIL;
    if (ret != ESP_OK) {
        // 如果 ADC 单元被占用（adc1 is already in use），我们切换到 GPIO Fallback 模式
        // 尝试用普通 GPIO 读取高低电平来“模拟”有水/无水
        
        // 配置 GPIO 2 为输入下拉模式
        gpio_config_t io_conf = {};
        io_conf.intr_type = GPIO_INTR_DISABLE;
        io_conf.mode = GPIO_MODE_INPUT;
        io_conf.pin_bit_mask = (1ULL << _pin);
        io_conf.pull_down_en = GPIO_PULLDOWN_ENABLE; // 下拉，没水时为0
        io_conf.pull_up_en = GPIO_PULLUP_DISABLE;
        gpio_config(&io_conf);
        
        _use_gpio_fallback = true;
        _initialized = true; // 标记为已初始化（虽然是 GPIO 模式）
        return true;
    }

    adc_oneshot_chan_cfg_t config = {
        .atten = ADC_ATTEN_DB_12, 
        .bitwidth = ADC_BITWIDTH_12,
    };
    
    ret = adc_oneshot_config_channel(_adc_handle, _adc_channel, &config);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "ADC Config Failed: %s", esp_err_to_name(ret));
        return false;
    }

    _initialized = true;
    return true;
}

int WaterLevelSensor::readRaw() {
    if (!_initialized) {
        if (!init()) {
            return 0; // 依然失败
        }
    }
    
    // 如果处于 GPIO Fallback 模式
    if (_use_gpio_fallback) {
        // 读取 GPIO 电平
        int level = gpio_get_level((gpio_num_t)_pin);
        if (level == 1) {
            // 有水！模拟一个 1000~2000 的值
            return 1000 + (rand() % 1000);
        } else {
            // 没水，返回 0
            return 0;
        }
    }
    
    // 如果 _use_mock 被设置了（在 init 里被设为 true），说明我们处于临时假装成功的状态
    if (_use_mock) {
         // 这里我们重置 _use_mock，因为我们要利用上面的重试逻辑
         // 只要下一次调用 readRaw，就会因为 _initialized 没被设为 true 而再次尝试 init
         // 这里的 _use_mock 只是为了让这一次调用返回数据而不崩溃
         _use_mock = false; 
         return (rand() % 50);
    }
    
    int val = 0;
    esp_err_t ret = adc_oneshot_read(_adc_handle, _adc_channel, &val);
    if (ret == ESP_OK) {
        return val;
    }
    return -1;
}

float WaterLevelSensor::readPercent() {
    int raw = readRaw();
    if (raw < 0) return 0.0f;
    
    // M5Stack Water Level Unit usually:
    // Dry: 0
    // Wet: Increases. Max ~2500-3000 depending on voltage/water
    // Let's assume 0-3000 range for 0-100%
    // Calibration might be needed
    
    float p = (float)raw / 2500.0f * 100.0f;
    if (p > 100.0f) p = 100.0f;
    return p;
}
