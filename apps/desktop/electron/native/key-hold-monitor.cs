using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

namespace NullMeshKeyHold
{
    internal static class Program
    {
        [DllImport("user32.dll")]
        private static extern short GetAsyncKeyState(int vKey);

        private static readonly object Sync = new object();
        private static int[][] _activeGroups = new int[0][];
        private static volatile bool _running = true;
        private static volatile bool _bindingChanged = false;

        private static int[][] ParseVkGroups(string payload)
        {
            if (string.IsNullOrEmpty(payload))
            {
                return new int[0][];
            }
            string[] groupTokens = payload.Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries);
            List<int[]> groups = new List<int[]>();
            for (int i = 0; i < groupTokens.Length; i++)
            {
                string[] vkTokens = groupTokens[i].Split(new[] { '|' }, StringSplitOptions.RemoveEmptyEntries);
                List<int> vks = new List<int>();
                for (int j = 0; j < vkTokens.Length; j++)
                {
                    int vk;
                    if (int.TryParse(vkTokens[j].Trim(), out vk) && vk > 0 && vk <= 255)
                    {
                        vks.Add(vk);
                    }
                }
                if (vks.Count > 0)
                {
                    groups.Add(vks.ToArray());
                }
            }
            return groups.ToArray();
        }

        private static void StdinReaderLoop()
        {
            try
            {
                string line;
                while (_running && (line = Console.In.ReadLine()) != null)
                {
                    string trimmed = line.Trim();
                    if (trimmed.Length == 0)
                    {
                        continue;
                    }
                    if (string.Equals(trimmed, "QUIT", StringComparison.OrdinalIgnoreCase))
                    {
                        _running = false;
                        break;
                    }
                    if (string.Equals(trimmed, "CLEAR", StringComparison.OrdinalIgnoreCase))
                    {
                        lock (Sync)
                        {
                            _activeGroups = new int[0][];
                            _bindingChanged = true;
                        }
                        continue;
                    }
                    if (trimmed.StartsWith("SET ", StringComparison.OrdinalIgnoreCase))
                    {
                        int[][] parsed = ParseVkGroups(trimmed.Substring(4).Trim());
                        lock (Sync)
                        {
                            _activeGroups = parsed;
                            _bindingChanged = true;
                        }
                    }
                }
            }
            catch
            {
                // Exit cleanly if stdin closes unexpectedly
            }
            _running = false;
        }

        private static bool EvaluatePressed(int[][] groups)
        {
            if (groups == null || groups.Length == 0)
            {
                return false;
            }
            for (int i = 0; i < groups.Length; i++)
            {
                int[] group = groups[i];
                bool groupDown = false;
                for (int j = 0; j < group.Length; j++)
                {
                    if ((GetAsyncKeyState(group[j]) & 0x8000) != 0)
                    {
                        groupDown = true;
                        break;
                    }
                }
                if (!groupDown)
                {
                    return false;
                }
            }
            return true;
        }

        [STAThread]
        private static int Main(string[] args)
        {
            Thread reader = new Thread(StdinReaderLoop);
            reader.IsBackground = true;
            reader.Start();

            bool lastDown = false;
            while (_running)
            {
                int[][] snapshot;
                bool changed;
                lock (Sync)
                {
                    snapshot = _activeGroups;
                    changed = _bindingChanged;
                    _bindingChanged = false;
                }

                if (changed && lastDown)
                {
                    lastDown = false;
                    Console.WriteLine("0");
                    Console.Out.Flush();
                }

                bool hasBinding = snapshot != null && snapshot.Length > 0;
                bool isDown = hasBinding && EvaluatePressed(snapshot);
                if (isDown != lastDown)
                {
                    lastDown = isDown;
                    Console.WriteLine(isDown ? "1" : "0");
                    Console.Out.Flush();
                }

                Thread.Sleep(hasBinding ? 15 : 60);
            }

            return 0;
        }
    }
}
