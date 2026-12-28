# Enumerate in DXGI order, the index accepted by ONNX Runtime's DirectML EP.
# WMI display order and CUDA ordinals do not describe the same adapter list.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class ImageStrideGraphics {
    // Unused methods retain their positions in the DXGI COM interfaces.
    [ComImport, Guid("770aae78-f26f-4dba-a829-253c83d1b387"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Factory {
        void SetPrivateData(); void SetPrivateDataInterface(); void GetPrivateData(); void GetParent();
        void EnumAdapters(); void MakeWindowAssociation(); void GetWindowAssociation();
        void CreateSwapChain(); void CreateSoftwareAdapter();
        [PreserveSig] int EnumAdapters1(uint index, out Adapter adapter);
    }
    [ComImport, Guid("29038f61-3839-4626-91fd-086879011a05"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface Adapter {
        void SetPrivateData(); void SetPrivateDataInterface(); void GetPrivateData(); void GetParent();
        void EnumOutputs(); void GetDesc();
        [PreserveSig] int CheckInterfaceSupport(ref Guid iid, out long version);
        [PreserveSig] int GetDesc1(out Description description);
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Description {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Name;
        public uint Vendor, Device, Subsystem, Revision;
        public UIntPtr DedicatedVideo, DedicatedSystem, SharedSystem;
        public uint LuidLow, LuidHigh, Flags;
    }
    [DllImport("dxgi.dll"), DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    static extern int CreateDXGIFactory1(ref Guid iid, out Factory factory);
    [DllImport("d3d12.dll"), DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    static extern int D3D12CreateDevice([MarshalAs(UnmanagedType.IUnknown)] object adapter,
        int featureLevel, ref Guid iid, IntPtr output);

    public static IEnumerable<object> List() {
        var factoryId = typeof(Factory).GUID;
        var deviceId = new Guid("189819f1-1db6-4b57-be54-1821339b85f7");
        var dxgiDeviceId = new Guid("54ec77fa-1377-44e6-8c32-88fd5f44c84c");
        Factory factory;
        Marshal.ThrowExceptionForHR(CreateDXGIFactory1(ref factoryId, out factory));
        try {
            for (uint index = 0; index < 32; index++) {
                Adapter adapter;
                if (factory.EnumAdapters1(index, out adapter) < 0) break;
                try {
                    Description d;
                    if (adapter.GetDesc1(out d) < 0 || (d.Flags & 2) != 0) continue;
                    // FL 11_0, null output tests support without creating a device.
                    if (D3D12CreateDevice(adapter, 0xb000, ref deviceId, IntPtr.Zero) < 0) continue;
                    // Some drivers don't supply a UMD version. Do not exclude those devices.
                    long version;
                    bool known = adapter.CheckInterfaceSupport(ref dxgiDeviceId, out version) >= 0 && version != 0;
                    yield return new {
                        index, name = d.Name, vendor = d.Vendor, device = d.Device, subsystem = d.Subsystem,
                        flags = d.Flags, driver = known ? version.ToString("x16") : null,
                        dedicated = d.DedicatedVideo.ToUInt64(), shared = d.SharedSystem.ToUInt64()
                    };
                } finally { Marshal.ReleaseComObject(adapter); }
            }
        } finally { Marshal.ReleaseComObject(factory); }
    }
}
'@
ConvertTo-Json -Compress -InputObject @([ImageStrideGraphics]::List())
