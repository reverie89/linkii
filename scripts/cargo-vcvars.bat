@echo off
REM Wrapper that loads the ARM64-native MSVC environment before running cargo.
REM The Bash tool starts a fresh shell per call, so vcvars must be re-loaded
REM each time. ARM64 host -> vcvarsarm64.bat produces native ARM64 binaries
REM matching the aarch64-pc-windows-msvc toolchain.
call "C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools\VC\Auxiliary\Build\vcvarsarm64.bat" >nul 2>&1
if errorlevel 1 (
  echo [cargo-vcvars] FAILED to load vcvarsarm64.bat 1>&2
  exit /b 1
)
cargo %*
