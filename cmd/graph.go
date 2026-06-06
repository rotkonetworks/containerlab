// Copyright 2020 Nokia
// Licensed under the BSD 3-Clause License.
// SPDX-License-Identifier: BSD-3-Clause

package cmd

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"html/template"
	"os"
	"sort"

	"github.com/charmbracelet/log"
	"github.com/spf13/cobra"
	clabcore "github.com/srl-labs/containerlab/core"
	clabruntime "github.com/srl-labs/containerlab/runtime"
	clabtypes "github.com/srl-labs/containerlab/types"
)

func graphCmd(o *Options) (*cobra.Command, error) {
	c := &cobra.Command{
		Use:   "graph",
		Short: "generate a topology graph",
		Long: "generate topology graph based on the topology definition file and " +
			"running containers\nreference: https://containerlab.dev/cmd/graph/",
		RunE: func(cobraCmd *cobra.Command, _ []string) error {
			return graphFn(cobraCmd.Context(), o)
		},
	}

	c.Flags().StringVarP(
		&o.Graph.Server,
		"srv",
		"s",
		o.Graph.Server,
		"HTTP server address serving the topology view",
	)
	c.Flags().BoolVarP(
		&o.Graph.Offline,
		"offline",
		"o",
		o.Graph.Offline,
		"use only information from topo file when building graph",
	)
	c.Flags().BoolVarP(
		&o.Graph.GenerateDotFile,
		"dot",
		"",
		o.Graph.GenerateDotFile,
		"generate dot file",
	)
	c.Flags().BoolVarP(
		&o.Graph.GenerateMermaid,
		"mermaid",
		"",
		o.Graph.GenerateMermaid,
		"print mermaid flowchart to stdout",
	)
	c.Flags().StringVarP(
		&o.Graph.MermaidDirection,
		"mermaid-direction", "",
		o.Graph.MermaidDirection,
		"specify direction of mermaid diagram",
	)
	c.Flags().StringSliceVar(
		&o.Graph.DrawIOArgs,
		"drawio-args",
		o.Graph.DrawIOArgs,
		"Additional flags to pass to the drawio diagram generation tool "+
			"(can be specified multiple times)",
	)
	c.Flags().BoolVarP(
		&o.Graph.GenerateDrawIO,
		"drawio",
		"",
		o.Graph.GenerateDrawIO,
		"generate drawio diagram file",
	)
	c.Flags().StringVarP(
		&o.Graph.DrawIOVersion,
		"drawio-version",
		"",
		o.Graph.DrawIOVersion,
		"version of the clab-io-draw container to use for generating drawio diagram file",
	)
	c.Flags().StringVarP(
		&o.Graph.Template,
		"template",
		"",
		o.Graph.Template,
		"Go html template used to generate the graph",
	)
	c.Flags().StringVarP(
		&o.Graph.StaticDirectory,
		"static-dir",
		"",
		o.Graph.StaticDirectory,
		"Serve static files from the specified directory",
	)
	c.Flags().StringVarP(
		&o.Graph.DataOverlay,
		"data-overlay",
		"",
		o.Graph.DataOverlay,
		"Path to a JSON file inlined into the graph template as window.overlay",
	)
	c.Flags().StringSliceVarP(
		&o.Filter.NodeFilter,
		"node-filter",
		"",
		o.Filter.NodeFilter,
		"comma separated list of nodes to include",
	)
	c.MarkFlagsMutuallyExclusive("dot", "mermaid", "drawio")

	return c, nil
}

func graphFn(ctx context.Context, o *Options) error {
	c, err := clabcore.NewContainerLab(o.ToClabOptions()...)
	if err != nil {
		return err
	}

	err = c.ResolveLinks()
	if err != nil {
		return err
	}

	if o.Graph.GenerateDotFile {
		return c.GenerateDotGraph(ctx)
	}

	if o.Graph.GenerateMermaid {
		return c.GenerateMermaidGraph(o.Graph.MermaidDirection)
	}

	if o.Graph.GenerateDrawIO {
		return c.GenerateDrawioDiagram(o.Graph.DrawIOVersion, o.Graph.DrawIOArgs)
	}

	gtopo := clabcore.GraphTopo{
		Nodes: make([]clabtypes.ContainerDetails, 0, len(c.Nodes)),
		Links: make([]clabcore.Link, 0, len(c.Links)),
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	var containers []clabruntime.GenericContainer
	// if offline mode is not enforced, list containers matching lab name
	if !o.Graph.Offline {
		containers, err = c.ListContainers(ctx,
			clabcore.WithListLabName(c.Config.Name))
		if err != nil {
			return err
		}

		log.Debugf("found %d containers", len(containers))
	}

	switch {
	case len(containers) == 0:
		c.BuildGraphFromTopo(&gtopo)
	case len(containers) > 0:
		c.BuildGraphFromDeployedLab(&gtopo, containers)
	}

	sort.Slice(gtopo.Nodes, func(i, j int) bool {
		return gtopo.Nodes[i].Name < gtopo.Nodes[j].Name
	})

	// Mine per-node exec lines for ip addr add statements so the graph carries
	// loopback and per-interface addresses without requiring link-level ipv4/ipv6.
	nodeAddrs := make(map[string]clabcore.NodeExecAddresses, len(c.Nodes))
	for name, node := range c.Nodes {
		nodeAddrs[name] = clabcore.MineExecAddresses(node.Config().Exec)
	}

	for i := range gtopo.Nodes {
		if na, ok := nodeAddrs[gtopo.Nodes[i].Name]; ok {
			gtopo.Nodes[i].LoopbacksIPv4 = na.Loopbacks.IPv4
			gtopo.Nodes[i].LoopbacksIPv6 = na.Loopbacks.IPv6
		}
	}

	for _, l := range c.Links {
		eps := l.GetEndpoints()

		ifaceDisplayNameA := eps[0].GetIfaceDisplayName()
		ifaceDisplayNameB := eps[1].GetIfaceDisplayName()
		srcName := eps[0].GetNode().GetShortName()
		tgtName := eps[1].GetNode().GetShortName()

		var sV4, sV6, tV4, tV6 []string
		if na, ok := nodeAddrs[srcName]; ok {
			if ia, ok := na.Interfaces[ifaceDisplayNameA]; ok {
				sV4, sV6 = ia.IPv4, ia.IPv6
			}
		}
		if na, ok := nodeAddrs[tgtName]; ok {
			if ia, ok := na.Interfaces[ifaceDisplayNameB]; ok {
				tV4, tV6 = ia.IPv4, ia.IPv6
			}
		}

		gtopo.Links = append(gtopo.Links, clabcore.Link{
			Source:         srcName,
			SourceEndpoint: ifaceDisplayNameA,
			Target:         tgtName,
			TargetEndpoint: ifaceDisplayNameB,
			MTU:            l.GetMTU(),
			Labels:         l.GetLabels(),
			IPv4:           l.GetIPv4(),
			IPv6:           l.GetIPv6(),
			SourceIPv4:     sV4,
			SourceIPv6:     sV6,
			TargetIPv4:     tV4,
			TargetIPv6:     tV6,
		})
	}

	b, err := json.Marshal(gtopo)
	if err != nil {
		return err
	}

	log.Debugf("generating graph using data: %s", string(b))
	topoD := clabcore.TopoData{
		Name: c.Config.Name,
		Data: template.JS(string(b)), // skipcq: GSC-G203
	}

	if o.Graph.DataOverlay != "" {
		overlayBytes, err := os.ReadFile(o.Graph.DataOverlay)
		if err != nil {
			return fmt.Errorf("reading --data-overlay %q: %w", o.Graph.DataOverlay, err)
		}
		var probe any
		if err := json.Unmarshal(overlayBytes, &probe); err != nil {
			return fmt.Errorf("parsing --data-overlay %q: %w", o.Graph.DataOverlay, err)
		}
		topoD.Overlay = template.JS(string(overlayBytes)) // skipcq: GSC-G203
	}

	return c.ServeTopoGraph(o.Graph.Template, o.Graph.StaticDirectory, o.Graph.Server, topoD)
}
