#!/usr/bin/env bash
# Boots one headless emulator from a Google system image and waits until it is ready.
# Usage: start-emulator.sh SYSTEM_IMAGE DEVICE_PROFILE
# The system image comes from the SDK manager with the licenses already accepted on the runner; stdin is closed so
# a new license prompt fails the step instead of being answered. Every wait has a limit, so a stuck emulator fails
# the step with its log instead of running out the job's time.
set -euo pipefail
image="$1"
device="$2"
sdk="${ANDROID_HOME:-$ANDROID_SDK_ROOT}"
adb="$sdk/platform-tools/adb"
log="${RUNNER_TEMP:-/tmp}/emulator.log"
# avdmanager writes the AVD under $XDG_CONFIG_HOME/.android when that is set (it is on GitHub runners), while the
# emulator looks under $HOME/.android, so both get the same folder explicitly.
export ANDROID_AVD_HOME="${ANDROID_AVD_HOME:-$HOME/.android/avd}"
mkdir -p "$ANDROID_AVD_HOME"

fail() {
  echo "::error::$1"
  echo "--- emulator log"; tail -80 "$log" 2> /dev/null || true
  echo "--- processes"; ps aux | grep -i '[q]emu\|[e]mulator' || true
  echo "--- adb devices"; timeout 20 "$adb" devices || true
  exit 1
}

echo "KVM: $(ls -l /dev/kvm 2>&1)"
# The emulator binary links against PulseAudio even with -no-audio, and the runner image no longer ships it.
if ! ldconfig -p | grep -q 'libpulse.so.0'; then
  echo "Installing libpulse0"
  timeout 300 sudo apt-get update -qq > /dev/null || true
  timeout 300 sudo apt-get install -y -qq --no-install-recommends libpulse0 > /dev/null || fail "could not install libpulse0"
fi
echo "Installing $image"
timeout 900 "$sdk/cmdline-tools/latest/bin/sdkmanager" --install "$image" "emulator" "platform-tools" < /dev/null \
  > "${RUNNER_TEMP:-/tmp}/sdkmanager.log" 2>&1 || { tr '\r' '\n' < "${RUNNER_TEMP:-/tmp}/sdkmanager.log" | tail -40; fail "the SDK manager could not install $image"; }
echo "Creating the $device AVD"
echo no | timeout 120 "$sdk/cmdline-tools/latest/bin/avdmanager" create avd --force -n test -k "$image" -d "$device" \
  || fail "could not create the AVD"
echo "Starting the emulator"
"$sdk/emulator/emulator" -list-avds | grep -qx test || fail "the emulator cannot see the AVD in $ANDROID_AVD_HOME"
"$sdk/emulator/emulator" -version | head -1 || true
stdbuf -oL -eL "$sdk/emulator/emulator" -avd test -no-window -no-audio -no-boot-anim -no-snapshot -no-metrics \
  -gpu swiftshader_indirect -camera-back none -camera-front none -accel on > "$log" 2>&1 &
emulator_pid=$!
timeout 300 "$adb" wait-for-device || fail "the emulator never showed up to adb"
for i in $(seq 1 180); do
  kill -0 "$emulator_pid" 2> /dev/null || fail "the emulator stopped"
  [ "$("$adb" shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = "1" ] && { echo "Booted after $((i * 5)) s"; break; }
  sleep 5
done
[ "$("$adb" shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = "1" ] || fail "the emulator did not finish booting in 15 minutes"
"$adb" shell settings put global window_animation_scale 0
"$adb" shell settings put global transition_animation_scale 0
"$adb" shell settings put global animator_duration_scale 0
"$adb" shell input keyevent 82 || true
"$adb" shell mkdir -p /data/local/tmp/unelora-shots
"$adb" shell chmod 777 /data/local/tmp/unelora-shots
