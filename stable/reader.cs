using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace ManiaTrackerOverlay
{
    internal sealed class StableReader : IDisposable
    {
        // The stable layout is documented in stable/ORIGIN.md. Addresses in
        // the game's managed objects are 32-bit, even with a 64-bit reader.
        private static readonly byte[] ScreenSignature = { 0x48, 0x83, 0xf8, 0x04, 0x73, 0x1e };
        private static readonly byte[] SelectionSignature = { 0xf8, 0x01, 0x74, 0x04, 0x83, 0x65 };
        private const string Waiting = "{\"status\":\"waiting\"}";
        private const string NoMap = "{\"status\":\"no-map\"}";
        private const string Unsupported = "{\"status\":\"unsupported\"}";
        private const int ScanChunk = 64 * 1024;

        private IntPtr handle;
        private readonly string installation;
        private readonly byte[] word = new byte[4];
        private uint screenSlot, mapSlot, modeSlot;
        private int lastId;
        private uint lastFolder, lastFile;
        private int? lastMapMode;
        private DateTime scanAgain, readFileAgain;
        private int scanDelayMs = 3000;

        private StableReader(IntPtr handle, string installation)
        {
            this.handle = handle;
            this.installation = installation;
        }

        private static StableReader Attach()
        {
            int session;
            using (Process self = Process.GetCurrentProcess()) session = self.SessionId;
            foreach (Process candidate in Process.GetProcessesByName("osu!"))
            {
                using (candidate)
                {
                    IntPtr opened = IntPtr.Zero;
                    try
                    {
                        if (candidate.SessionId != session) continue;
                        opened = OpenProcess(0x0410, false, candidate.Id); // Query information and read memory.
                        bool wow64;
                        if (opened == IntPtr.Zero || !IsWow64Process(opened, out wow64) || !wow64) continue;
                        StringBuilder image = new StringBuilder(32768);
                        int size = image.Capacity;
                        if (!QueryFullProcessImageName(opened, 0, image, ref size)) continue;
                        string filename = image.ToString();
                        if (!String.Equals(Path.GetFileName(filename), "osu!.exe", StringComparison.OrdinalIgnoreCase)) continue;
                        StableReader reader = new StableReader(opened, Path.GetDirectoryName(filename));
                        opened = IntPtr.Zero;
                        return reader;
                    }
                    catch (InvalidOperationException) { }
                    catch (System.ComponentModel.Win32Exception) { }
                    finally { if (opened != IntPtr.Zero) CloseHandle(opened); }
                }
            }
            return null;
        }

        private bool Running()
        {
            uint code;
            return GetExitCodeProcess(handle, out code) && code == 259; // STILL_ACTIVE
        }

        private bool Read(ulong address, byte[] buffer, int size)
        {
            if (address < 0x10000 || address + (uint)size > 0x100000000UL) return false;
            UIntPtr bytesRead;
            return ReadProcessMemory(handle, (IntPtr)(long)address, buffer, (UIntPtr)size, out bytesRead)
                && bytesRead.ToUInt64() == (ulong)size;
        }

        private uint? ReadWord(ulong address)
        {
            return Read(address, word, word.Length) ? BitConverter.ToUInt32(word, 0) : (uint?)null;
        }

        private string ReadString(uint address)
        {
            uint? length = ReadWord((ulong)address + 4);
            if (!length.HasValue || length.Value == 0 || length.Value > 255) return null;
            byte[] bytes = new byte[(int)length.Value * 2];
            return Read((ulong)address + 8, bytes, bytes.Length) ? Encoding.Unicode.GetString(bytes) : null;
        }

        private static bool Matches(byte[] buffer, int at, byte[] signature)
        {
            for (int i = 0; i < signature.Length; ++i)
                if (buffer[at + i] != signature[i]) return false;
            return true;
        }

        private void Scan()
        {
            byte[] buffer = new byte[ScanChunk];
            ulong address = 0;
            int budget = 64 * 1024 * 1024;
            while (address < 0x100000000UL && budget > 0 && (screenSlot == 0 || mapSlot == 0))
            {
                MemoryRegion region;
                if (VirtualQueryEx(handle, (IntPtr)(long)address, out region, (UIntPtr)Marshal.SizeOf(typeof(MemoryRegion))) == UIntPtr.Zero) break;
                ulong start = (ulong)region.BaseAddress.ToInt64();
                ulong end = Math.Min(0x100000000UL, start + region.Size.ToUInt64());
                if (end <= address) break;
                address = end;
                // Scan committed private JIT code pages only. No writable or
                // executable process rights are requested by the reader.
                if (region.State != 0x1000 || region.Type != 0x20000 || (region.Protect & 0x100) != 0) continue;
                uint protection = region.Protect & 0xff;
                if (protection != 0x20 && protection != 0x40 && protection != 0x80) continue;
                while (end - start >= 6 && budget >= 6 && (screenSlot == 0 || mapSlot == 0))
                {
                    int count = (int)Math.Min(Math.Min((ulong)buffer.Length, end - start), (ulong)budget);
                    budget -= count;
                    if (Read(start, buffer, count))
                    {
                        for (int i = 0; i <= count - 6; ++i)
                        {
                            ulong match = start + (uint)i;
                            if (screenSlot == 0 && buffer[i] == ScreenSignature[0] && Matches(buffer, i, ScreenSignature))
                            {
                                uint slot = ReadWord(match - 4) ?? 0;
                                if (ReadWord(slot) <= 32) screenSlot = slot;
                            }
                            if (mapSlot == 0 && buffer[i] == SelectionSignature[0] && Matches(buffer, i, SelectionSignature))
                            {
                                uint candidateMode = ReadWord(match - 0x33) ?? 0;
                                uint candidateMap = ReadWord(match - 0x0c) ?? 0;
                                if (ReadWord(candidateMode) <= 3 && ReadWord(candidateMap).HasValue)
                                {
                                    modeSlot = candidateMode;
                                    mapSlot = candidateMap;
                                }
                            }
                        }
                    }
                    start += (uint)(count - 5);
                }
            }
        }

        private string Snapshot(out int delay)
        {
            DateTime now = DateTime.UtcNow;
            delay = 3000;
            if ((screenSlot == 0 || mapSlot == 0) && now >= scanAgain)
            {
                Scan();
                scanAgain = DateTime.UtcNow.AddMilliseconds(scanDelayMs);
                scanDelayMs = screenSlot != 0 && mapSlot != 0 ? 3000 : Math.Min(30000, scanDelayMs * 2);
            }
            if (screenSlot == 0 || mapSlot == 0) return Waiting;
            uint? screen = ReadWord(screenSlot);
            uint? mode = ReadWord(modeSlot);
            if (!screen.HasValue || screen > 32 || !mode.HasValue || mode > 3)
            {
                screenSlot = mapSlot = 0;
                return Waiting;
            }
            bool playing = screen == 2;
            delay = playing ? 4000 : 800;
            if (!playing && screen != 5 && screen != 7 && screen != 12 && screen != 13 &&
                screen != 14 && screen != 17 && screen != 18) return NoMap;
            if (mode != 3) return WithPlaying(Unsupported, playing);

            uint map = ReadWord(mapSlot) ?? 0;
            if (map == 0) return WithPlaying(NoMap, playing);
            int id = unchecked((int)(ReadWord((ulong)map + 0xc8) ?? 0));
            if (id <= 0) return WithPlaying(NoMap, playing);
            uint folder = ReadWord((ulong)map + 0x78) ?? 0;
            uint file = ReadWord((ulong)map + 0x90) ?? 0;
            if (id != lastId || folder != lastFolder || file != lastFile || (!lastMapMode.HasValue && now >= readFileAgain))
            {
                lastId = id;
                lastFolder = folder;
                lastFile = file;
                lastMapMode = ReadMode(installation, ReadString(folder), ReadString(file));
                readFileAgain = now.AddSeconds(3);
            }
            // The map object can be reused or relocated by the game during a read.
            if (ReadWord(mapSlot) != map || ReadWord((ulong)map + 0xc8) != (uint)id ||
                ReadWord(screenSlot) != screen || ReadWord(modeSlot) != mode) return WithPlaying(NoMap, playing);
            if (!lastMapMode.HasValue) return WithPlaying(Waiting, playing);
            if (lastMapMode != 3) return WithPlaying(Unsupported, playing);
            return WithPlaying("{\"status\":\"selected\",\"beatmapId\":" + id.ToString(CultureInfo.InvariantCulture) + "}", playing);
        }

        private static string WithPlaying(string state, bool playing)
        {
            return playing ? state.Substring(0, state.Length - 1) + ",\"playing\":true}" : state;
        }

        private static bool SafeName(string name)
        {
            return !String.IsNullOrEmpty(name) && name != "." && name != ".." && !name.EndsWith(".") && !name.EndsWith(" ")
                && name.IndexOfAny(Path.GetInvalidFileNameChars()) < 0;
        }

        private static string ReadHeader(string filename, int limit)
        {
            using (FileStream file = new FileStream(filename, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (StreamReader reader = new StreamReader(file, Encoding.UTF8, true))
            {
                char[] buffer = new char[limit];
                return new string(buffer, 0, reader.ReadBlock(buffer, 0, limit));
            }
        }

        internal static int? ReadMode(string installation, string folder, string file)
        {
            if (!SafeName(folder) || !SafeName(file) || !file.EndsWith(".osu", StringComparison.OrdinalIgnoreCase)) return null;
            try
            {
                string songs = "Songs";
                string user = Environment.UserName;
                string config = Path.Combine(installation, "osu!." + user + ".cfg");
                if (File.Exists(config))
                {
                    foreach (string line in ReadHeader(config, 32768).Split('\n'))
                    {
                        int eq = line.IndexOf('=');
                        if (eq <= 0 || !String.Equals(line.Substring(0, eq).Trim(), "BeatmapDirectory", StringComparison.OrdinalIgnoreCase)) continue;
                        string value = line.Substring(eq + 1).Trim();
                        if (value.Length > 0) songs = value;
                        break;
                    }
                }
                string directory = Path.GetFullPath(Path.Combine(installation, songs));
                if (directory.StartsWith("\\\\", StringComparison.Ordinal)) return null;
                string header = ReadHeader(Path.Combine(directory, folder, file), 16384);
                return ParseMode(header);
            }
            catch (IOException) { return null; }
            catch (UnauthorizedAccessException) { return null; }
            catch (ArgumentException) { return null; }
            catch (NotSupportedException) { return null; }
        }

        internal static int? ParseMode(string header)
        {
            using (StringReader reader = new StringReader(header))
            {
                string line = reader.ReadLine();
                if (line == null || !line.StartsWith("osu file format v", StringComparison.Ordinal)) return null;
                bool general = false;
                while ((line = reader.ReadLine()) != null)
                {
                    string entry = line.Trim();
                    if (entry.StartsWith("[", StringComparison.Ordinal))
                    {
                        if (general) return 0;
                        general = entry == "[General]";
                    }
                    if (!general || !entry.StartsWith("Mode:", StringComparison.Ordinal)) continue;
                    int mode;
                    return Int32.TryParse(entry.Substring(5).Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out mode)
                        && mode >= 0 && mode <= 3 ? mode : (int?)null;
                }
                return null;
            }
        }

        public void Dispose()
        {
            if (handle == IntPtr.Zero) return;
            CloseHandle(handle);
            handle = IntPtr.Zero;
        }

        private static void Main(string[] args)
        {
            bool once = args.Length == 1 && args[0] == "--once";
            using (Process self = Process.GetCurrentProcess())
            {
                try { self.PriorityClass = ProcessPriorityClass.BelowNormal; }
                catch (System.ComponentModel.Win32Exception) { }
            }
            using (ManualResetEvent parentExited = new ManualResetEvent(false))
            {
                if (!once)
                {
                    Thread parent = new Thread(() => {
                        try { Console.ReadLine(); }
                        catch (IOException) { }
                        finally { parentExited.Set(); }
                    });
                    parent.IsBackground = true;
                    parent.Start();
                }
                StableReader game = null;
                try
                {
                    do
                    {
                        if (game == null || !game.Running())
                        {
                            if (game != null) game.Dispose();
                            game = Attach();
                        }
                        int delay = 3000;
                        Console.WriteLine(game == null ? Waiting : game.Snapshot(out delay));
                        if (once || parentExited.WaitOne(delay)) break;
                    } while (true);
                }
                catch (IOException) { }
                finally { if (game != null) game.Dispose(); }
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MemoryRegion
        {
            internal IntPtr BaseAddress, AllocationBase;
            internal uint AllocationProtect;
            internal UIntPtr Size;
            internal uint State, Protect, Type;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(uint access, bool inherit, int id);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool IsWow64Process(IntPtr handle, out bool wow64);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        private static extern bool QueryFullProcessImageName(IntPtr handle, int flags, StringBuilder file, ref int size);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetExitCodeProcess(IntPtr handle, out uint code);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern UIntPtr VirtualQueryEx(IntPtr handle, IntPtr address, out MemoryRegion region, UIntPtr length);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool ReadProcessMemory(IntPtr handle, IntPtr address, [Out] byte[] buffer, UIntPtr size, out UIntPtr bytesRead);
    }
}
