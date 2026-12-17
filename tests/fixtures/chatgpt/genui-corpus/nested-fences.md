````markdown
# Example documentation

The following is an SVG example:

```svg
<svg xmlns="http://www.w3.org/2000/svg"
     viewBox="0 0 200 100">
  <text x="10" y="20">Preserve this label</text>
  <circle cx="100" cy="50" r="30" fill="red"/>
</svg>
```

Here is an alternative tilde-fenced example:

~~~xml
<svg viewBox="0 0 100 100">
  <text x="10" y="50">{x + y}</text>
</svg>
~~~

The inline example `<svg><text>Hello</text></svg>`
should also remain literal source code.

The following placeholder is documentation, not
an actual attachment:

![Example](cc-attachment:example-id)
````

The literal inline SVG example `<svg viewBox="0 0 20 20"><circle r="8"/></svg>` outside that code block should likewise remain code, without producing an image attachment.
