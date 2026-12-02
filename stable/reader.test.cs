using System;
using System.Runtime.InteropServices;
using System.Text;

internal static class StableFixture
{
    private static IntPtr memory;

    private static void Pointer(int location, int target)
    {
        Marshal.WriteInt32(memory, location, IntPtr.Add(memory, target).ToInt32());
    }

    private static void ManagedString(int location, string text)
    {
        byte[] data = Encoding.Unicode.GetBytes(text);
        Marshal.WriteInt32(memory, location + 4, text.Length);
        Marshal.Copy(data, 0, IntPtr.Add(memory, location + 8), data.Length);
    }

    private static void Main()
    {
        memory = VirtualAlloc(IntPtr.Zero, (UIntPtr)4096, 0x3000, 0x40);
        if (memory == IntPtr.Zero) throw new InvalidOperationException("Cannot allocate fixture page");

        byte[] screen = { 0x48, 0x83, 0xf8, 0x04, 0x73, 0x1e };
        Marshal.Copy(screen, 0, IntPtr.Add(memory, 0x100), screen.Length);
        Pointer(0x100 - 4, 0x300);
        byte[] selection = { 0xf8, 0x01, 0x74, 0x04, 0x83, 0x65 };
        Marshal.Copy(selection, 0, IntPtr.Add(memory, 0x200), selection.Length);
        Pointer(0x200 - 0x0c, 0x304);
        Pointer(0x200 - 0x33, 0x308);
        Pointer(0x304, 0x400);
        Pointer(0x400 + 0x78, 0x600);
        ManagedString(0x600, "测试歌曲");
        ManagedString(0x700, "难度.osu");
        ManagedString(0x800, "Converted.osu");
        ManagedString(0x900, "Second.osu");

        string command = "native";
        do
        {
            bool converted = command == "converted" || command == "converted-play";
            bool second = command == "second";
            Marshal.WriteInt32(memory, 0x300, command == "play" || command == "converted-play" ? 2 : command == "menu" ? 0 : 5);
            Marshal.WriteInt32(memory, 0x308, command == "other-mode" ? 0 : 3);
            Marshal.WriteInt32(memory, 0x400 + 0xc8, command == "local" ? -1 : second ? 456 : 123);
            Pointer(0x400 + 0x90, converted ? 0x800 : second ? 0x900 : 0x700);
            Console.WriteLine("ready");
        } while ((command = Console.ReadLine()) != null);
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr VirtualAlloc(IntPtr address, UIntPtr size, uint allocationType, uint protect);
}
