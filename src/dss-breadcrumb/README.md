# @vltpkg/dss-breadcrumb

The Dependency Selector Syntax breadcrumb utilities used by the vlt
client.

A returned "Breadcrumb" object is a data structure that contains a
linked list of items that where parsed from a given Dependency
Selector Syntax query string that can be used to navigate through a
given graph.

## Usage

```js
import { parseBreadcrumb } from '@vltpkg/dss-breadcrumb'

// Parse a selector string into a breadcrumb
const breadcrumb = parseBreadcrumb(':root > #a')

// Use the breadcrumb to navigate through the query
console.log(breadcrumb.current.value) // :root
breadcrumb.next()
console.log(breadcrumb.current.value) // a
```

A selector list gets one breadcrumb per selector:

```js
import { parseBreadcrumbs } from '@vltpkg/dss-breadcrumb'

const [first, second] = parseBreadcrumbs('#a > #b, :root > #c')
console.log(first.last.value) // #b
console.log(second.last.value) // #c
```
