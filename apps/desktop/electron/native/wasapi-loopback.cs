using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

namespace NullMesh.WasapiLoopback
{
    internal static class Program
    {
        private const int TARGET_SAMPLE_RATE = 48000;
        private const int TARGET_CHANNELS = 2;
        private const int CHUNK_FRAMES = 960; // 20ms @ 48 kHz
        private const int CHUNK_BYTES = CHUNK_FRAMES * TARGET_CHANNELS * 4; // 7680 bytes

        private const int CLSCTX_ALL = 23;
        private const int AUDCLNT_SHAREMODE_SHARED = 0;
        private const uint AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
        private const uint AUDCLNT_STREAMFLAGS_EVENTCALLBACK = 0x00040000;
        private const uint AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM = 0x80000000;
        private const uint AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY = 0x08000000;
        private const int AUDCLNT_BUFFERFLAGS_SILENT = 0x2;

        private const ushort WAVE_FORMAT_PCM = 1;
        private const ushort WAVE_FORMAT_IEEE_FLOAT = 3;
        private const ushort WAVE_FORMAT_EXTENSIBLE = 0xFFFE;

        private static readonly Guid IID_IAudioClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
        private static readonly Guid IID_IAudioCaptureClient = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");
        private static readonly Guid KSDATAFORMAT_SUBTYPE_PCM = new Guid("00000001-0000-0010-8000-00aa00389b71");
        private static readonly Guid KSDATAFORMAT_SUBTYPE_IEEE_FLOAT = new Guid("00000003-0000-0010-8000-00aa00389b71");

        private static volatile bool _running = true;
        private static AutoResetEvent _captureEvent = new AutoResetEvent(false);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [MTAThread]
        public static int Main(string[] args)
        {
            uint excludePid = 0;
            uint includePid = 0;
            long includeHwnd = 0;

            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--exclude-pid" && i + 1 < args.Length)
                {
                    uint.TryParse(args[++i], out excludePid);
                }
                else if (args[i] == "--include-pid" && i + 1 < args.Length)
                {
                    uint.TryParse(args[++i], out includePid);
                }
                else if (args[i] == "--include-hwnd" && i + 1 < args.Length)
                {
                    long.TryParse(args[++i], out includeHwnd);
                }
            }

            if (includeHwnd != 0)
            {
                uint hwndPid = 0;
                GetWindowThreadProcessId(new IntPtr(includeHwnd), out hwndPid);
                if (hwndPid != 0 && hwndPid != excludePid)
                {
                    includePid = hwndPid;
                }
            }

            Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e)
            {
                e.Cancel = true;
                _running = false;
                try { _captureEvent.Set(); } catch { }
            };

            // Exit immediately if parent closes stdin pipe
            Thread stdinWatcher = new Thread(delegate()
            {
                try
                {
                    Stream stdin = Console.OpenStandardInput();
                    byte[] tmp = new byte[16];
                    while (_running && stdin.Read(tmp, 0, tmp.Length) > 0) { }
                }
                catch
                {
                }
                _running = false;
                try { _captureEvent.Set(); } catch { }
            });
            stdinWatcher.IsBackground = true;
            stdinWatcher.Start();

            IAudioClient audioClient = null;
            CaptureFormat inputFormat = new CaptureFormat();
            string activeTier = null;
            bool useEventCallback = false;
            IntPtr eventHandle = _captureEvent.SafeWaitHandle.DangerousGetHandle();

            // Tier 1a: Target-app-only Process Loopback (when sharing a specific application window)
            if (includePid != 0)
            {
                string tier1aErr;
                audioClient = TryInitProcessLoopback(includePid, 0, eventHandle, out inputFormat, out useEventCallback, out tier1aErr);
                if (audioClient != null)
                {
                    activeTier = "app-loopback";
                }
            }

            // Tier 1b: Full-desktop Process Loopback (excludes NullMesh's own PID to prevent peer echo)
            if (audioClient == null && excludePid != 0)
            {
                string tier1Err;
                audioClient = TryInitProcessLoopback(excludePid, 1, eventHandle, out inputFormat, out useEventCallback, out tier1Err);
                if (audioClient != null)
                {
                    activeTier = "process-loopback";
                }
            }

            // Tier 2: Default render endpoint with OS AUTOCONVERTPCM to 48 kHz stereo float32
            if (audioClient == null)
            {
                audioClient = TryInitDefaultEndpoint(true, out inputFormat);
                if (audioClient != null)
                {
                    activeTier = "endpoint-autoconvert";
                    useEventCallback = false;
                }
            }

            // Tier 3: Default render endpoint in native MixFormat + inline downmix/resample
            if (audioClient == null)
            {
                audioClient = TryInitDefaultEndpoint(false, out inputFormat);
                if (audioClient != null)
                {
                    activeTier = "endpoint-mixformat";
                    useEventCallback = false;
                }
            }

            if (audioClient == null)
            {
                Console.Error.WriteLine("ERROR:All WASAPI loopback tiers failed");
                try { _captureEvent.Dispose(); } catch { }
                return 2;
            }

            object captureObj;
            Guid capGuid = IID_IAudioCaptureClient;
            int hr = audioClient.GetService(ref capGuid, out captureObj);
            if (hr < 0 || captureObj == null)
            {
                Console.Error.WriteLine("ERROR:IAudioCaptureClient failed hr=0x" + hr.ToString("X8"));
                Marshal.ReleaseComObject(audioClient);
                try { _captureEvent.Dispose(); } catch { }
                return 3;
            }

            IAudioCaptureClient captureClient = (IAudioCaptureClient)captureObj;
            hr = audioClient.Start();
            if (hr < 0)
            {
                Console.Error.WriteLine("ERROR:IAudioClient.Start failed hr=0x" + hr.ToString("X8"));
                Marshal.ReleaseComObject(captureClient);
                Marshal.ReleaseComObject(audioClient);
                try { _captureEvent.Dispose(); } catch { }
                return 4;
            }

            Console.Error.WriteLine("READY:" + activeTier);
            Console.Error.Flush();

            try
            {
                Stream stdout = Console.OpenStandardOutput();
                StreamAudioLoop(captureClient, inputFormat, stdout, _captureEvent, useEventCallback);
            }
            finally
            {
                try { audioClient.Stop(); } catch { }
                Marshal.ReleaseComObject(captureClient);
                Marshal.ReleaseComObject(audioClient);
                try { _captureEvent.Dispose(); } catch { }
            }

            return 0;
        }

        private static IAudioClient ActivateProcessLoopbackClient(
            uint targetPid,
            uint loopbackMode,
            out string error)
        {
            error = null;
            IntPtr paramsPtr = IntPtr.Zero;
            try
            {
                AUDIOCLIENT_ACTIVATION_PARAMS actParams = new AUDIOCLIENT_ACTIVATION_PARAMS();
                actParams.ActivationType = 1; // AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK
                actParams.ProcessLoopbackParams.TargetProcessId = targetPid;
                actParams.ProcessLoopbackParams.ProcessLoopbackMode = loopbackMode;

                int paramsSize = Marshal.SizeOf(typeof(AUDIOCLIENT_ACTIVATION_PARAMS));
                paramsPtr = Marshal.AllocHGlobal(paramsSize);
                Marshal.StructureToPtr(actParams, paramsPtr, false);

                PROPVARIANT_BLOB prop = new PROPVARIANT_BLOB();
                prop.vt = 65; // VT_BLOB
                prop.cbSize = (uint)paramsSize;
                prop.pBlobData = paramsPtr;

                ActivationCompletionHandler handler = new ActivationCompletionHandler();
                IActivateAudioInterfaceAsyncOperation asyncOp;
                Guid iid = IID_IAudioClient;
                int hr = ActivateAudioInterfaceAsync(
                    "VAD\\Process_Loopback",
                    ref iid,
                    ref prop,
                    handler,
                    out asyncOp);

                if (hr < 0 || asyncOp == null)
                {
                    error = "ActivateAudioInterfaceAsync hr=0x" + hr.ToString("X8");
                    return null;
                }

                if (!handler.Wait(2500))
                {
                    error = "ActivateAudioInterfaceAsync timed out";
                    return null;
                }

                int activateHr;
                object activatedObj;
                int getHr = asyncOp.GetActivateResult(out activateHr, out activatedObj);
                Marshal.ReleaseComObject(asyncOp);

                if (getHr < 0 || activateHr < 0 || activatedObj == null)
                {
                    error = "GetActivateResult hr=0x" + activateHr.ToString("X8");
                    return null;
                }

                return (IAudioClient)activatedObj;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return null;
            }
            finally
            {
                if (paramsPtr != IntPtr.Zero) Marshal.FreeHGlobal(paramsPtr);
            }
        }

        private static IAudioClient TryInitProcessLoopback(
            uint targetPid,
            uint loopbackMode,
            IntPtr eventHandle,
            out CaptureFormat fmt,
            out bool useEventCallback,
            out string error)
        {
            fmt = CreateTargetFormat();
            useEventCallback = false;
            error = null;

            uint[] attemptFlags = new uint[]
            {
                // Attempt 1: Native 48 kHz event-driven without autoconvert resampler
                AUDCLNT_STREAMFLAGS_LOOPBACK |
                AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                // Attempt 2: Event-driven with OS autoconvert fallback
                AUDCLNT_STREAMFLAGS_LOOPBACK |
                AUDCLNT_STREAMFLAGS_EVENTCALLBACK |
                AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
                AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                // Attempt 3: Polling fallback for older Windows builds
                AUDCLNT_STREAMFLAGS_LOOPBACK |
                AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
                AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY
            };
            bool[] attemptEvent = new bool[] { true, true, false };
            long[] attemptBuffer = new long[] { 0, 0, 1000000 };

            for (int i = 0; i < attemptFlags.Length; i++)
            {
                string actErr;
                IAudioClient client = ActivateProcessLoopbackClient(targetPid, loopbackMode, out actErr);
                if (client == null)
                {
                    error = actErr;
                    return null;
                }

                IntPtr wfxPtr = IntPtr.Zero;
                try
                {
                    wfxPtr = AllocTargetWaveFormatEx();
                    int initHr = client.Initialize(
                        AUDCLNT_SHAREMODE_SHARED,
                        attemptFlags[i],
                        attemptBuffer[i],
                        0,
                        wfxPtr,
                        IntPtr.Zero);
                    if (initHr < 0)
                    {
                        error = "ProcessLoopback Initialize hr=0x" + initHr.ToString("X8");
                        Marshal.ReleaseComObject(client);
                        continue;
                    }

                    if (attemptEvent[i])
                    {
                        int evHr = client.SetEventHandle(eventHandle);
                        if (evHr < 0)
                        {
                            error = "ProcessLoopback SetEventHandle hr=0x" + evHr.ToString("X8");
                            Marshal.ReleaseComObject(client);
                            continue;
                        }
                    }

                    useEventCallback = attemptEvent[i];
                    return client;
                }
                catch (Exception ex)
                {
                    error = ex.Message;
                    try { Marshal.ReleaseComObject(client); } catch { }
                }
                finally
                {
                    if (wfxPtr != IntPtr.Zero) Marshal.FreeHGlobal(wfxPtr);
                }
            }

            return null;
        }

        private static IAudioClient TryInitDefaultEndpoint(bool useAutoConvert, out CaptureFormat fmt)
        {
            fmt = CreateTargetFormat();
            IMMDeviceEnumerator enumerator = null;
            IMMDevice device = null;
            IntPtr wfxPtr = IntPtr.Zero;
            bool coTaskAllocated = false;

            try
            {
                enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
                int hr = enumerator.GetDefaultAudioEndpoint(0, 1, out device); // eRender=0, eConsole=1
                if (hr < 0 || device == null) return null;

                Guid iid = IID_IAudioClient;
                object clientObj;
                hr = device.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out clientObj);
                if (hr < 0 || clientObj == null) return null;

                IAudioClient client = (IAudioClient)clientObj;

                if (useAutoConvert)
                {
                    wfxPtr = AllocTargetWaveFormatEx();
                    uint flags = AUDCLNT_STREAMFLAGS_LOOPBACK |
                                 AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
                                 AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
                    hr = client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 1000000, 0, wfxPtr, IntPtr.Zero);
                    if (hr < 0)
                    {
                        Marshal.ReleaseComObject(client);
                        return null;
                    }
                    fmt = CreateTargetFormat();
                    return client;
                }
                else
                {
                    hr = client.GetMixFormat(out wfxPtr);
                    if (hr < 0 || wfxPtr == IntPtr.Zero)
                    {
                        Marshal.ReleaseComObject(client);
                        return null;
                    }
                    coTaskAllocated = true;
                    fmt = ParseWaveFormat(wfxPtr);
                    hr = client.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, 1000000, 0, wfxPtr, IntPtr.Zero);
                    if (hr < 0)
                    {
                        Marshal.ReleaseComObject(client);
                        return null;
                    }
                    return client;
                }
            }
            catch
            {
                return null;
            }
            finally
            {
                if (wfxPtr != IntPtr.Zero)
                {
                    if (coTaskAllocated) Marshal.FreeCoTaskMem(wfxPtr);
                    else Marshal.FreeHGlobal(wfxPtr);
                }
                if (device != null) Marshal.ReleaseComObject(device);
                if (enumerator != null) Marshal.ReleaseComObject(enumerator);
            }
        }

        private static void StreamAudioLoop(
            IAudioCaptureClient captureClient,
            CaptureFormat fmt,
            Stream stdout,
            AutoResetEvent captureEvent,
            bool useEventCallback)
        {
            byte[] outChunk = new byte[CHUNK_BYTES];
            float[] stereoAccum = new float[CHUNK_FRAMES * 2 * 16];
            int stereoAccumFrames = 0;

            double resamplePos = 0.0;
            double resampleStep = (double)fmt.SampleRate / (double)TARGET_SAMPLE_RATE;

            double ticksPerMs = Stopwatch.Frequency / 1000.0;
            long lastRealPacketTicks = Stopwatch.GetTimestamp();
            long lastEmitTicks = lastRealPacketTicks;

            while (_running)
            {
                uint packetLength;
                int hr = captureClient.GetNextPacketSize(out packetLength);
                if (hr < 0) break;

                if (packetLength == 0)
                {
                    // Only inject keepalive silence after 100ms of true desktop silence
                    long nowTicks = Stopwatch.GetTimestamp();
                    if ((nowTicks - lastRealPacketTicks) / ticksPerMs >= 100.0 &&
                        (nowTicks - lastEmitTicks) / ticksPerMs >= 20.0)
                    {
                        Array.Clear(outChunk, 0, outChunk.Length);
                        stdout.Write(outChunk, 0, outChunk.Length);
                        stdout.Flush();
                        lastEmitTicks = Stopwatch.GetTimestamp();
                    }
                    if (useEventCallback && captureEvent != null)
                    {
                        captureEvent.WaitOne(20);
                    }
                    else
                    {
                        Thread.Sleep(5);
                    }
                    continue;
                }

                while (packetLength > 0 && _running)
                {
                    IntPtr dataPtr;
                    uint numFrames;
                    uint flags;
                    ulong devPos;
                    ulong qpcPos;

                    hr = captureClient.GetBuffer(out dataPtr, out numFrames, out flags, out devPos, out qpcPos);
                    if (hr < 0)
                    {
                        _running = false;
                        break;
                    }

                    if (numFrames > 0)
                    {
                        lastRealPacketTicks = Stopwatch.GetTimestamp();
                    }

                    try
                    {
                        bool isSilent = (flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || dataPtr == IntPtr.Zero;
                        if (fmt.SampleRate == TARGET_SAMPLE_RATE && fmt.Channels == TARGET_CHANNELS && fmt.IsFloat && fmt.BitsPerSample == 32)
                        {
                            // Fast-path: already 48kHz stereo float32
                            int frameOffset = 0;
                            while (frameOffset < (int)numFrames)
                            {
                                int available = (int)numFrames - frameOffset;
                                int space = CHUNK_FRAMES - stereoAccumFrames;
                                int toCopy = available < space ? available : space;

                                if (isSilent)
                                {
                                    Array.Clear(stereoAccum, stereoAccumFrames * 2, toCopy * 2);
                                }
                                else
                                {
                                    IntPtr src = new IntPtr(dataPtr.ToInt64() + (long)frameOffset * fmt.BlockAlign);
                                    Marshal.Copy(src, stereoAccum, stereoAccumFrames * 2, toCopy * 2);
                                }

                                stereoAccumFrames += toCopy;
                                frameOffset += toCopy;

                                if (stereoAccumFrames == CHUNK_FRAMES)
                                {
                                    Buffer.BlockCopy(stereoAccum, 0, outChunk, 0, CHUNK_BYTES);
                                    stdout.Write(outChunk, 0, CHUNK_BYTES);
                                    stdout.Flush();
                                    stereoAccumFrames = 0;
                                    lastEmitTicks = Stopwatch.GetTimestamp();
                                }
                            }
                        }
                        else
                        {
                            // Generic downmix + resample path for Tier 3 exotic formats
                            int nFrames = (int)numFrames;
                            float[] stereoIn = new float[nFrames * 2];
                            if (!isSilent)
                            {
                                DecodePacketToStereoFloat(dataPtr, nFrames, fmt, stereoIn);
                            }

                            while (resamplePos < nFrames)
                            {
                                int idx0 = (int)resamplePos;
                                int idx1 = idx0 + 1 < nFrames ? idx0 + 1 : idx0;
                                float frac = (float)(resamplePos - idx0);

                                float l = stereoIn[idx0 * 2] + (stereoIn[idx1 * 2] - stereoIn[idx0 * 2]) * frac;
                                float r = stereoIn[idx0 * 2 + 1] + (stereoIn[idx1 * 2 + 1] - stereoIn[idx0 * 2 + 1]) * frac;

                                stereoAccum[stereoAccumFrames * 2] = l;
                                stereoAccum[stereoAccumFrames * 2 + 1] = r;
                                stereoAccumFrames++;

                                if (stereoAccumFrames == CHUNK_FRAMES)
                                {
                                    Buffer.BlockCopy(stereoAccum, 0, outChunk, 0, CHUNK_BYTES);
                                    stdout.Write(outChunk, 0, CHUNK_BYTES);
                                    stdout.Flush();
                                    stereoAccumFrames = 0;
                                    lastEmitTicks = Stopwatch.GetTimestamp();
                                }
                                resamplePos += resampleStep;
                            }
                            resamplePos -= nFrames;
                        }
                    }
                    finally
                    {
                        captureClient.ReleaseBuffer(numFrames);
                    }

                    hr = captureClient.GetNextPacketSize(out packetLength);
                    if (hr < 0) break;
                }
            }
        }

        private static void DecodePacketToStereoFloat(IntPtr dataPtr, int nFrames, CaptureFormat fmt, float[] stereoOut)
        {
            int byteCount = nFrames * fmt.BlockAlign;
            byte[] raw = new byte[byteCount];
            Marshal.Copy(dataPtr, raw, 0, byteCount);

            int bytesPerSample = fmt.BitsPerSample / 8;
            for (int f = 0; f < nFrames; f++)
            {
                int frameBase = f * fmt.BlockAlign;
                float left = 0f;
                float right = 0f;

                if (fmt.Channels == 1)
                {
                    left = ReadSampleAsFloat(raw, frameBase, fmt.IsFloat, fmt.BitsPerSample);
                    right = left;
                }
                else
                {
                    left = ReadSampleAsFloat(raw, frameBase, fmt.IsFloat, fmt.BitsPerSample);
                    right = ReadSampleAsFloat(raw, frameBase + bytesPerSample, fmt.IsFloat, fmt.BitsPerSample);
                    // Mix surround/center channels cleanly into stereo if > 2 channels
                    if (fmt.Channels >= 6)
                    {
                        float center = ReadSampleAsFloat(raw, frameBase + 2 * bytesPerSample, fmt.IsFloat, fmt.BitsPerSample) * 0.707f;
                        float rl = ReadSampleAsFloat(raw, frameBase + 4 * bytesPerSample, fmt.IsFloat, fmt.BitsPerSample) * 0.707f;
                        float rr = ReadSampleAsFloat(raw, frameBase + 5 * bytesPerSample, fmt.IsFloat, fmt.BitsPerSample) * 0.707f;
                        left = Math.Max(-1f, Math.Min(1f, left + center + rl));
                        right = Math.Max(-1f, Math.Min(1f, right + center + rr));
                    }
                }

                stereoOut[f * 2] = left;
                stereoOut[f * 2 + 1] = right;
            }
        }

        private static float ReadSampleAsFloat(byte[] raw, int offset, bool isFloat, int bits)
        {
            if (isFloat && bits == 32)
            {
                return BitConverter.ToSingle(raw, offset);
            }
            if (!isFloat && bits == 16)
            {
                short s = BitConverter.ToInt16(raw, offset);
                return s / 32768f;
            }
            if (!isFloat && bits == 24)
            {
                int val = raw[offset] | (raw[offset + 1] << 8) | ((sbyte)raw[offset + 2] << 16);
                return val / 8388608f;
            }
            if (!isFloat && bits == 32)
            {
                int val = BitConverter.ToInt32(raw, offset);
                return val / 2147483648f;
            }
            return 0f;
        }

        private static CaptureFormat CreateTargetFormat()
        {
            CaptureFormat f = new CaptureFormat();
            f.SampleRate = TARGET_SAMPLE_RATE;
            f.Channels = TARGET_CHANNELS;
            f.BitsPerSample = 32;
            f.BlockAlign = TARGET_CHANNELS * 4;
            f.IsFloat = true;
            return f;
        }

        private static IntPtr AllocTargetWaveFormatEx()
        {
            WAVEFORMATEX wfx = new WAVEFORMATEX();
            wfx.wFormatTag = WAVE_FORMAT_IEEE_FLOAT;
            wfx.nChannels = TARGET_CHANNELS;
            wfx.nSamplesPerSec = TARGET_SAMPLE_RATE;
            wfx.wBitsPerSample = 32;
            wfx.nBlockAlign = (ushort)(wfx.nChannels * (wfx.wBitsPerSample / 8));
            wfx.nAvgBytesPerSec = wfx.nSamplesPerSec * wfx.nBlockAlign;
            wfx.cbSize = 0;

            IntPtr ptr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(WAVEFORMATEX)));
            Marshal.StructureToPtr(wfx, ptr, false);
            return ptr;
        }

        private static CaptureFormat ParseWaveFormat(IntPtr ptr)
        {
            WAVEFORMATEX wfx = (WAVEFORMATEX)Marshal.PtrToStructure(ptr, typeof(WAVEFORMATEX));
            CaptureFormat f = new CaptureFormat();
            f.SampleRate = (int)wfx.nSamplesPerSec;
            f.Channels = wfx.nChannels;
            f.BitsPerSample = wfx.wBitsPerSample;
            f.BlockAlign = wfx.nBlockAlign;

            if (wfx.wFormatTag == WAVE_FORMAT_IEEE_FLOAT)
            {
                f.IsFloat = true;
            }
            else if (wfx.wFormatTag == WAVE_FORMAT_PCM)
            {
                f.IsFloat = false;
            }
            else if (wfx.wFormatTag == WAVE_FORMAT_EXTENSIBLE && wfx.cbSize >= 22)
            {
                WAVEFORMATEXTENSIBLE ext = (WAVEFORMATEXTENSIBLE)Marshal.PtrToStructure(ptr, typeof(WAVEFORMATEXTENSIBLE));
                f.IsFloat = ext.SubFormat == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT;
            }
            return f;
        }

        private struct CaptureFormat
        {
            public int SampleRate;
            public int Channels;
            public int BitsPerSample;
            public int BlockAlign;
            public bool IsFloat;
        }

        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        private struct WAVEFORMATEX
        {
            public ushort wFormatTag;
            public ushort nChannels;
            public uint nSamplesPerSec;
            public uint nAvgBytesPerSec;
            public ushort nBlockAlign;
            public ushort wBitsPerSample;
            public ushort cbSize;
        }

        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        private struct WAVEFORMATEXTENSIBLE
        {
            public WAVEFORMATEX Format;
            public ushort wValidBitsPerSample;
            public uint dwChannelMask;
            public Guid SubFormat;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS
        {
            public uint TargetProcessId;
            public uint ProcessLoopbackMode;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct AUDIOCLIENT_ACTIVATION_PARAMS
        {
            public uint ActivationType;
            public AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS ProcessLoopbackParams;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct PROPVARIANT_BLOB
        {
            public ushort vt;
            public ushort wReserved1;
            public ushort wReserved2;
            public ushort wReserved3;
            public uint cbSize;
            public uint padding;
            public IntPtr pBlobData;
        }

        [DllImport("Mmdevapi.dll", ExactSpelling = true, PreserveSig = true)]
        private static extern int ActivateAudioInterfaceAsync(
            [MarshalAs(UnmanagedType.LPWStr)] string deviceInterfacePath,
            ref Guid riid,
            ref PROPVARIANT_BLOB activationParams,
            IActivateAudioInterfaceCompletionHandler completionHandler,
            out IActivateAudioInterfaceAsyncOperation activationOperation);

        [ComImport]
        [Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
        private class MMDeviceEnumeratorCom { }

        [ComImport]
        [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMMDeviceEnumerator
        {
            int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
            int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
        }

        [ComImport]
        [Guid("D666063F-1587-4E43-81F1-B948E807363F")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMMDevice
        {
            int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
        }

        [ComImport]
        [Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioClient
        {
            int Initialize(int shareMode, uint streamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr audioSessionGuid);
            int GetBufferSize(out uint pNumBufferFrames);
            int GetStreamLatency(out long phnsLatency);
            int GetCurrentPadding(out uint pNumPaddingFrames);
            int IsFormatSupported(int shareMode, IntPtr pFormat, out IntPtr ppClosestMatch);
            int GetMixFormat(out IntPtr ppDeviceFormat);
            int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
            int Start();
            int Stop();
            int Reset();
            int SetEventHandle(IntPtr eventHandle);
            int GetService(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
        }

        [ComImport]
        [Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioCaptureClient
        {
            int GetBuffer(out IntPtr ppData, out uint pNumFramesToRead, out uint pdwFlags, out ulong pu64DevicePosition, out ulong pu64QPCPosition);
            int ReleaseBuffer(uint numFramesRead);
            int GetNextPacketSize(out uint pNumFramesInNextPacket);
        }

        [ComImport]
        [Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IActivateAudioInterfaceAsyncOperation
        {
            int GetActivateResult(out int activateResult, [MarshalAs(UnmanagedType.IUnknown)] out object activatedInterface);
        }

        [ComImport]
        [Guid("41D949AB-9862-444A-80F6-C261334DA5EB")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IActivateAudioInterfaceCompletionHandler
        {
            int ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation);
        }

        [ComImport]
        [Guid("94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAgileObject { }

        private sealed class ActivationCompletionHandler : IActivateAudioInterfaceCompletionHandler, IAgileObject
        {
            private readonly ManualResetEventSlim _done = new ManualResetEventSlim(false);

            public int ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation)
            {
                _done.Set();
                return 0;
            }

            public bool Wait(int timeoutMs)
            {
                return _done.Wait(timeoutMs);
            }
        }
    }
}
