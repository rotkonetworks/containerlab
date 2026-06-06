// Copyright 2020 Nokia
// Licensed under the BSD 3-Clause License.
// SPDX-License-Identifier: BSD-3-Clause

package core

import (
	"testing"

	"github.com/google/go-cmp/cmp"
)

func TestMineExecAddresses(t *testing.T) {
	tests := map[string]struct {
		in   []string
		want NodeExecAddresses
	}{
		"empty": {
			in:   nil,
			want: NodeExecAddresses{Interfaces: map[string]IfaceAddresses{}},
		},
		"mixed v4, v6, loopback and unrelated lines": {
			in: []string{
				"ip link set dev eth1 up",
				"ip addr add 10.10.100.0/31 dev eth4",
				"ip -6 addr add fd00:10:100::/127 dev eth4",
				"ip addr add 10.0.0.100/32 dev lo",
				"ip -6 addr add fd00::100/128 dev lo",
				"/usr/lib/frr/frrinit.sh start",
			},
			want: NodeExecAddresses{
				Loopbacks: IfaceAddresses{
					IPv4: []string{"10.0.0.100/32"},
					IPv6: []string{"fd00::100/128"},
				},
				Interfaces: map[string]IfaceAddresses{
					"eth4": {
						IPv4: []string{"10.10.100.0/31"},
						IPv6: []string{"fd00:10:100::/127"},
					},
				},
			},
		},
		"multiple addrs on the same interface": {
			in: []string{
				"ip addr add 103.139.89.10/32 dev lo",
				"ip addr add 103.139.89.100/32 dev lo",
				"ip -6 addr add 2a0e:fd45:2dd0::10/128 dev lo",
			},
			want: NodeExecAddresses{
				Loopbacks: IfaceAddresses{
					IPv4: []string{"103.139.89.10/32", "103.139.89.100/32"},
					IPv6: []string{"2a0e:fd45:2dd0::10/128"},
				},
				Interfaces: map[string]IfaceAddresses{},
			},
		},
		"iproute2 syntax variants": {
			in: []string{
				"ip address add 10.10.100.0/31 dev eth4",
				"ip a add 10.10.101.0/31 dev eth5",
				"ip -4 addr add 10.10.102.0/31 dev eth6",
				"ip addr add fd00:10:200::/127 dev eth7",
				"ip -6 a add fd00:10:201::/127 dev eth8",
				"ip route add default via 10.10.100.1",
				"ip link set dev eth9 mtu 9000",
			},
			want: NodeExecAddresses{
				Interfaces: map[string]IfaceAddresses{
					"eth4": {IPv4: []string{"10.10.100.0/31"}},
					"eth5": {IPv4: []string{"10.10.101.0/31"}},
					"eth6": {IPv4: []string{"10.10.102.0/31"}},
					"eth7": {IPv6: []string{"fd00:10:200::/127"}},
					"eth8": {IPv6: []string{"fd00:10:201::/127"}},
				},
			},
		},
		"address with trailing modifiers": {
			in: []string{
				"ip addr add 10.20.0.1/24 dev eth1 scope link",
				"ip -6 addr add fd00:20::1/64 dev eth1 nodad",
			},
			want: NodeExecAddresses{
				Interfaces: map[string]IfaceAddresses{
					"eth1": {
						IPv4: []string{"10.20.0.1/24"},
						IPv6: []string{"fd00:20::1/64"},
					},
				},
			},
		},
	}

	for name, tc := range tests {
		t.Run(name, func(t *testing.T) {
			got := MineExecAddresses(tc.in)
			if diff := cmp.Diff(tc.want, got); diff != "" {
				t.Errorf("MineExecAddresses() mismatch (-want +got):\n%s", diff)
			}
		})
	}
}
