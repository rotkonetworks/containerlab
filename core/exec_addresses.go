// Copyright 2020 Nokia
// Licensed under the BSD 3-Clause License.
// SPDX-License-Identifier: BSD-3-Clause

package core

import "strings"

// IfaceAddresses holds the IPv4 and IPv6 addresses assigned to a single interface.
type IfaceAddresses struct {
	IPv4 []string `json:"ipv4,omitempty"`
	IPv6 []string `json:"ipv6,omitempty"`
}

// NodeExecAddresses is the parsed view of a node's exec block: addresses on lo
// and per-interface addresses keyed by interface name.
type NodeExecAddresses struct {
	Loopbacks  IfaceAddresses
	Interfaces map[string]IfaceAddresses
}

// MineExecAddresses extracts `ip [-4|-6] {addr|address|a} add <addr> dev <iface>`
// statements from a node's exec list. Family is taken from -4/-6 when explicit,
// otherwise inferred from whether the address contains a colon.
func MineExecAddresses(execLines []string) NodeExecAddresses {
	out := NodeExecAddresses{Interfaces: map[string]IfaceAddresses{}}

	for _, line := range execLines {
		f := strings.Fields(line)
		if len(f) < 6 || f[0] != "ip" {
			continue
		}

		i := 1
		family := ""

		switch f[i] {
		case "-4":
			family = "v4"
			i++
		case "-6":
			family = "v6"
			i++
		}

		if len(f)-i < 5 || f[i+1] != "add" || f[i+3] != "dev" {
			continue
		}

		obj := f[i]
		if obj != "addr" && obj != "address" && obj != "a" {
			continue
		}

		addr := f[i+2]
		dev := f[i+4]

		if family == "" {
			if strings.Contains(addr, ":") {
				family = "v6"
			} else {
				family = "v4"
			}
		}

		if dev == "lo" {
			if family == "v4" {
				out.Loopbacks.IPv4 = append(out.Loopbacks.IPv4, addr)
			} else {
				out.Loopbacks.IPv6 = append(out.Loopbacks.IPv6, addr)
			}
			continue
		}

		ia := out.Interfaces[dev]
		if family == "v4" {
			ia.IPv4 = append(ia.IPv4, addr)
		} else {
			ia.IPv6 = append(ia.IPv6, addr)
		}
		out.Interfaces[dev] = ia
	}

	return out
}
