#!/usr/bin/env bash
# Boots one headless emulator from a Google system image and waits until it is ready.
# Usage: start-emulator.sh SYSTEM_IMAGE DEVICE_PROFILE
# The system image comes from the SDK manager with the licenses already accepted on the runner; stdin is closed so
# a new license prompt fails the step instead of being answered.
set -euo pipefail
image="$1"
device="$2"
sdk="${ANDROID_HOME:-$ANDROID_SDK_ROOT}"
"$sdk/cmdline-tools/latest/bin/sdkmanager" --install "$image" "emulator" "platform-tools" < /dev/null > /dev/null
echo no | "$sdk/cmdline-tools/latest/bin/avdmanager" create avd --force -n test -k "$image" -d "$device" > /dev/null
"$sdk/emulator/emulator" -avd test -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect \
  -camera-back none -camera-front none > "${RUNNER_TEMP:-/tmp}/emulator.log" 2>&1 &
"$sdk/platform-tools/adb" wait-for-device
for _ in $(seq 1 150); do
  [ "$("$sdk/platform-tools/adb" shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = "1" ] && break
  sleep 4
done
adb="$sdk/platform-tools/adb"
[ "$($adb shell getprop sys.boot_completed | tr -d '\r')" = "1" ] || { tail -50 "${RUNNER_TEMP:-/tmp}/emulator.log"; exit 1; }
$adb shell settings put global window_animation_scale 0
$adb shell settings put global transition_animation_scale 0
$adb shell settings put global animator_duration_scale 0
$adb shell input keyevent 82 || true
$adb shell mkdir -p /data/local/tmp/unelora-shots
$adb shell chmod 777 /data/local/tmp/unelora-shots
